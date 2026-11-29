import {
  AccessModifier,
  ArrayLiteralExpression,
  ArrayTypeNameNode,
  MapTypeNameNode,
  SetTypeNameNode,
  AssignmentStatement,
  BinaryExpression,
  BlockStatement,
  BreakStatement,
  ClassDeclaration,
  ClassFieldDeclaration,
  ClassMethodDeclaration,
  ClassTypeNameNode,
  CallArgument,
  CallExpression,
  CatchClause,
  ConstructorDeclaration,
  ContinueStatement,
  DoWhileStatement,
  Expression,
  ExpressionStatement,
  ForClauseStatement,
  ForStatement,
  FunctionExpression,
  FunctionDeclaration,
  IdentifierExpression,
  IfStatement,
  IndexExpression,
  MapLiteralEntry,
  MapLiteralExpression,
  SetLiteralExpression,
  EmptyBraceLiteral,
  ImportDeclaration,
  LiteralExpression,
  MainFunction,
  MemberExpression,
  ParameterDeclaration,
  Program,
  ReturnStatement,
  Statement,
  TryStatement,
  TypeName,
  UnaryExpression,
  VariableDeclaration,
  WhileStatement,
} from './ast';
import { DiagnosticBag, SourceRange } from './diagnostics';
import { Token, TokenKind, keywordDisplay, tokenDisplay } from './tokens';
import { PrimitiveTypeName } from './types';

export interface ParseResult {
  readonly program: Program | null;
  readonly diagnostics: DiagnosticBag;
}

type ExpressionContext = 'value' | 'condition';

export class Parser {
  private readonly diagnostics = new DiagnosticBag();
  private current = 0;
  private expressionContext: ExpressionContext = 'value';
  // Позиция последней подсказки про кавычку в строке — защита от повтора.
  private quoteHintAt = -1;
  // Пределы глубины: парсер, семантика и кодоген обходят дерево рекурсивно,
  // и без предела программа-матрёшка роняла компилятор голым V8-текстом
  // «Maximum call stack size exceeded» (жанр предела — как у веб-шаблонов).
  private nestingDepth = 0;
  private depthErrorReported = false;
  // Длинная цепочка операций (`1+1+…` тысячами) строит глубокое дерево и
  // роняет уже семантику — считаем узлы одного выражения-оператора.
  private expressionNodes = 0;
  private chainErrorReported = false;

  private static readonly MAX_NESTING_DEPTH = 300;
  private static readonly MAX_EXPRESSION_NODES = 2000;

  constructor(private readonly tokens: readonly Token[]) {}

  parseProgram(): ParseResult {
    const start = this.peek().range.start;
    const imports: ImportDeclaration[] = [];
    const topLevelDeclarations: Array<ClassDeclaration | FunctionDeclaration | VariableDeclaration> = [];
    let main: MainFunction | null = null;

    while (this.match(TokenKind.KwUse)) {
      imports.push(this.parseImport(this.previous()));
    }

    while (!this.isAtEnd()) {
      if (this.check(TokenKind.KwClass)) {
        topLevelDeclarations.push(this.parseClassDeclaration());
        // Необязательная ';' после класса — безвредная привычка из C++.
        this.match(TokenKind.Semicolon);
        continue;
      }

      if (this.check(TokenKind.KwMain)) {
        if (main !== null) {
          this.error(this.peek().range, "entry point 'main' is already declared");
        }
        main = this.parseMainFunction();
        continue;
      }

      if (this.check(TokenKind.KwConst)) {
        topLevelDeclarations.push(this.parseVariableDeclaration());
        continue;
      }

      // `contract` перед функцией файла: контракт — метод класса. Говорим один
      // раз, слово пропускаем — функция разбирается как обычная.
      if (this.check(TokenKind.KwContract)) {
        this.error(this.peek().range, "'contract' marks a method of a class — a function outside a class cannot be a contract");
        this.advance();
        continue;
      }

      // 'function greet(...) { ... }' без типа результата: раньше отсюда
      // сыпался каскад из девяти сообщений, ни одно из которых не называло
      // причину. Говорим один раз и разбираем функцию как void — остальной
      // файл при этом цел (тот же жанр, что и для методов класса).
      if (this.check(TokenKind.KwFunction)) {
        const functionToken = this.peek();
        const name = this.tokens[this.current + 1];
        this.error(
          functionToken.range,
          name && name.kind === TokenKind.Identifier
            ? `function '${name.lexeme}' needs a result type before 'function' — write 'void function ${name.lexeme}()' if it returns nothing`
            : "a function needs a result type before 'function' — write 'void function' if it returns nothing",
        );
        this.advance();
        const recovered = this.finishFunctionDeclaration({ kind: 'PrimitiveTypeName', name: 'void', range: functionToken.range });
        if (recovered.name === 'main') {
          if (main !== null) this.error(recovered.range, "entry point 'main' is already declared");
          main = this.mainFromFunctionDeclaration(recovered);
        } else {
          topLevelDeclarations.push(recovered);
        }
        continue;
      }

      if (this.checkTypeStart()) {
        const declaration = this.parseTopLevelDeclaration();
        if (declaration.kind === 'FunctionDeclaration' && declaration.name === 'main') {
          if (main !== null) {
            this.error(declaration.range, "entry point 'main' is already declared");
          }
          main = this.mainFromFunctionDeclaration(declaration);
          continue;
        }
        topLevelDeclarations.push(declaration);
        continue;
      }

      if (this.checkStatementStart()) {
        const statement = this.parseStatement();
        this.error(
          statement.range,
          "executable statements must be inside 'main()' or another function, not at top level",
        );
        continue;
      }

      this.error(this.peek().range, `unexpected token ${tokenDisplay(this.peek().kind)} at top level`);
      this.advance();
    }

    const end = main?.range.end
      ?? topLevelDeclarations[topLevelDeclarations.length - 1]?.range.end
      ?? imports[imports.length - 1]?.range.end
      ?? this.peek().range.end;

    return {
      program: {
        kind: 'Program',
        imports,
        declarations: topLevelDeclarations,
        main,
        range: { start, end },
      },
      diagnostics: this.diagnostics,
    };
  }

  private parseImport(useToken: Token): ImportDeclaration {
    const moduleToken = this.consume(TokenKind.Identifier, 'expected library name after use');
    this.consume(TokenKind.Semicolon, "expected ';' after use declaration");
    return {
      kind: 'ImportDeclaration',
      moduleName: moduleToken.lexeme,
      moduleNameRange: moduleToken.range,
      range: { start: useToken.range.start, end: this.previous().range.end },
    };
  }

  private parseMainFunction(): MainFunction | null {
    const main = this.consume(TokenKind.KwMain, "expected 'main' entry point");
    if (main.kind !== TokenKind.KwMain) return null;

    this.consume(TokenKind.LeftParen, "expected '(' after main");
    this.consume(TokenKind.RightParen, "expected ')' after main");
    const body = this.parseBlock();

    return {
      kind: 'MainFunction',
      nameRange: main.range,
      returnType: this.voidTypeName(main.range),
      parameters: [],
      body,
      range: { start: main.range.start, end: body.range.end },
    };
  }

  private mainFromFunctionDeclaration(declaration: FunctionDeclaration): MainFunction {
    return {
      kind: 'MainFunction',
      nameRange: declaration.nameRange,
      returnType: declaration.returnType,
      parameters: declaration.parameters,
      body: declaration.body,
      range: declaration.range,
    };
  }

  private parseTopLevelDeclaration(): FunctionDeclaration | VariableDeclaration {
    const declaredType = this.parseTypeName();
    if (this.match(TokenKind.KwFunction)) {
      return this.finishFunctionDeclaration(declaredType);
    }
    return this.finishVariableDeclaration(declaredType, false, declaredType.range.start);
  }

  private finishFunctionDeclaration(returnType: TypeName): FunctionDeclaration {
    const name = this.consumeFunctionName();
    this.consume(TokenKind.LeftParen, "expected '(' after function name");
    const parameters = this.parseParameterList();
    const body = this.parseBlock();
    return {
      kind: 'FunctionDeclaration',
      returnType,
      name: name.lexeme,
      nameRange: name.range,
      parameters,
      body,
      range: { start: returnType.range.start, end: body.range.end },
    };
  }

  private consumeFunctionName(): Token {
    if (this.check(TokenKind.Identifier, TokenKind.KwMain)) return this.advance();
    // Ключевое слово на месте имени функции (`int function static(...)`): та же
    // одна строка, что у переменных, вместо каскада по всему файлу.
    if (keywordDisplay(this.peek().kind) !== undefined && this.checkNext(TokenKind.LeftParen)) return this.consumeName('expected function name');
    this.error(this.peek().range, 'expected function name');
    return {
      kind: TokenKind.Identifier,
      lexeme: '',
      literal: null,
      range: this.peek().range,
    };
  }

  private voidTypeName(range: SourceRange): TypeName {
    return {
      kind: 'PrimitiveTypeName',
      name: 'void',
      range,
    };
  }

  private parseBlock(): BlockStatement {
    const leftBrace = this.consume(TokenKind.LeftBrace, "expected '{' to start a block");
    const statements: Statement[] = [];

    while (!this.check(TokenKind.RightBrace) && !this.isAtEnd()) {
      statements.push(this.parseStatement());
    }

    const rightBrace = this.consume(TokenKind.RightBrace, "expected '}' to close a block");
    return {
      kind: 'BlockStatement',
      statements,
      range: { start: leftBrace.range.start, end: rightBrace.range.end },
    };
  }

  private parseStatement(): Statement {
    // Каждый оператор — свежий счёт выражения-цепочки.
    if (this.nestingDepth === 0) {
      this.expressionNodes = 0;
      this.chainErrorReported = false;
    }
    if (this.nestingDepth >= Parser.MAX_NESTING_DEPTH) {
      return this.refuseDeepNesting();
    }
    this.nestingDepth = this.nestingDepth + 1;
    try {
      return this.parseStatementInner();
    } finally {
      this.nestingDepth = this.nestingDepth - 1;
    }
  }

  /** Глубина превышена: одна ошибка словами, хвост матрёшки съедается до
   *  конца оператора — без каскада «expected …» на каждую скобку. */
  private refuseDeepNesting(): Statement {
    const range = this.peek().range;
    if (!this.depthErrorReported) {
      this.error(range, `the code is nested more than ${Parser.MAX_NESTING_DEPTH} levels deep — simplify it`);
      this.depthErrorReported = true;
    }
    let braces = 0;
    while (!this.isAtEnd()) {
      if (this.check(TokenKind.LeftBrace)) braces = braces + 1;
      if (this.check(TokenKind.RightBrace)) {
        if (braces === 0) break;
        braces = braces - 1;
      }
      if (braces === 0 && this.check(TokenKind.Semicolon)) {
        this.advance();
        break;
      }
      this.advance();
    }
    return {
      kind: 'ExpressionStatement',
      expression: { kind: 'LiteralExpression', value: 0, valueType: 'int', range },
      range,
    };
  }

  private parseStatementInner(): Statement {
    if (this.check(TokenKind.KwConst)) {
      return this.parseVariableDeclaration();
    }

    // Класс внутри функции — частый ритуал из других языков; безликое
    // «expected expression, got 'class'» не объясняло, что классы живут
    // снаружи (улов методистов, 2026-08-29). Объявление честно
    // разбирается и выбрасывается — каскада восстановления нет.
    if (this.check(TokenKind.KwClass)) {
      const classToken = this.peek();
      const declaration = this.parseClassDeclaration();
      const range = { start: classToken.range.start, end: declaration.range.end };
      this.error(range, `class '${declaration.name}' must be declared outside of functions`);
      return {
        kind: 'ExpressionStatement',
        expression: { kind: 'LiteralExpression', value: 0, valueType: 'int', range },
        range,
      };
    }

    if (this.checkTypeStart()) {
      return this.parseVariableDeclaration();
    }

    if (this.check(TokenKind.KwIf)) {
      return this.parseIfStatement();
    }

    if (this.check(TokenKind.Identifier) && this.peek().lexeme === 'elif' && this.checkNext(TokenKind.LeftParen)) {
      const elifToken = this.advance();
      this.error(elifToken.range, "'elif' is not an Idyllium keyword — write 'else if'");
      return this.parseIfStatement(elifToken);
    }

    if (this.check(TokenKind.KwTry)) {
      return this.parseTryStatement();
    }

    if (this.check(TokenKind.KwWhile)) {
      return this.parseWhileStatement();
    }

    if (this.check(TokenKind.KwDo)) {
      return this.parseDoWhileStatement();
    }

    if (this.check(TokenKind.KwFor)) {
      return this.parseForStatement();
    }

    if (this.check(TokenKind.KwBreak)) {
      return this.parseBreakStatement();
    }

    if (this.check(TokenKind.KwContinue)) {
      return this.parseContinueStatement();
    }

    if (this.check(TokenKind.KwReturn)) {
      return this.parseReturnStatement();
    }

    if (this.check(TokenKind.LeftBrace)) {
      return this.parseBlock();
    }

    if (this.check(TokenKind.KwElse)) {
      const elseToken = this.advance();
      this.error(
        elseToken.range,
        "'else' has no matching 'if'; without braces an if branch contains only one statement (wrap multiple statements in '{ ... }')",
      );
      return this.parseStatement();
    }

    if (this.check(TokenKind.KwCatch, TokenKind.KwFinally)) {
      return this.parseOrphanTryClause();
    }

    return this.parseExpressionStatement();
  }

  private checkStatementStart(): boolean {
    return this.check(
      TokenKind.KwIf,
      TokenKind.KwTry,
      TokenKind.KwWhile,
      TokenKind.KwDo,
      TokenKind.KwFor,
      TokenKind.KwBreak,
      TokenKind.KwContinue,
      TokenKind.KwReturn,
      TokenKind.LeftBrace,
      TokenKind.KwElse,
      TokenKind.KwCatch,
      TokenKind.KwFinally,
      TokenKind.IntLiteral,
      TokenKind.FloatLiteral,
      TokenKind.StringLiteral,
      TokenKind.CharLiteral,
      TokenKind.KwTrue,
      TokenKind.KwFalse,
      TokenKind.KwNull,
      TokenKind.LeftBracket,
      TokenKind.Identifier,
      TokenKind.KwDiv,
      TokenKind.KwMod,
      TokenKind.KwThis,
      TokenKind.LeftParen,
      TokenKind.Minus,
      TokenKind.KwNot,
    );
  }

  // Поглощает хвост вложенного объявления: скобки параметров и блок тела
  // с балансом скобок. Только для восстановления после ошибки.
  private skipBalancedTail(): void {
    if (this.check(TokenKind.LeftParen)) {
      let depth = 0;
      while (!this.isAtEnd()) {
        if (this.check(TokenKind.LeftParen)) depth += 1;
        if (this.check(TokenKind.RightParen)) depth -= 1;
        this.advance();
        if (depth === 0) break;
      }
    }
    if (this.check(TokenKind.LeftBrace)) {
      let depth = 0;
      while (!this.isAtEnd()) {
        if (this.check(TokenKind.LeftBrace)) depth += 1;
        if (this.check(TokenKind.RightBrace)) depth -= 1;
        this.advance();
        if (depth === 0) break;
      }
    }
  }

  private parseVariableDeclaration(): VariableDeclaration {
    const constToken = this.match(TokenKind.KwConst) ? this.previous() : null;
    const declaredType = this.parseTypeName();
    return this.finishVariableDeclaration(
      declaredType,
      constToken !== null,
      constToken?.range.start ?? declaredType.range.start,
    );
  }

  private finishVariableDeclaration(
    declaredType: TypeName,
    isConst: boolean,
    start: SourceRange['start'],
  ): VariableDeclaration {
    // «int function helper(...) { ... }» внутри функции — ритуал вложенных
    // объявлений (в Python def внутри def легален); раньше падало жаргоном
    // «'function' is a keyword...». Сигнатура и тело поглощаются целиком.
    if (this.check(TokenKind.KwFunction)) {
      const functionToken = this.advance();
      const nestedName = this.check(TokenKind.Identifier) ? this.advance().lexeme : 'function';
      this.error(
        { start, end: functionToken.range.end },
        `a function must be declared outside of other functions`,
      );
      this.skipBalancedTail();
      return {
        kind: 'VariableDeclaration',
        declaredType,
        name: `__nested_${nestedName}`,
        nameRange: functionToken.range,
        isConst,
        initializer: null,
        constructorArgs: null,
        range: { start, end: functionToken.range.end },
      };
    }
    const name = this.consumeName('expected variable name');
    let initializer: Expression | null = null;
    let constructorArgs: CallArgument[] | null = null;

    if (this.match(TokenKind.Equal)) {
      initializer = this.parseExpression();
    } else if (this.match(TokenKind.LeftParen)) {
      constructorArgs = this.parseArgumentListAfterLeftParen();
    }

    const semicolon = this.consume(TokenKind.Semicolon, "expected ';' after variable declaration");
    return {
      kind: 'VariableDeclaration',
      isConst,
      declaredType,
      name: name.lexeme,
      nameRange: name.range,
      initializer,
      constructorArgs,
      range: { start, end: semicolon.range.end },
    };
  }

  private parseClassDeclaration(): ClassDeclaration {
    const classToken = this.consume(TokenKind.KwClass, "expected 'class'");
    const name = this.consumeName('expected class name');
    let baseName: string | null = null;
    let baseNameRange: SourceRange | null = null;

    if (this.match(TokenKind.KwExtends)) {
      // `extends int`: встроенный тип — не класс. Один отказ словами вместо каскада
      // синтаксических ошибок; сам тип (вместе с <…>) пропускаем и разбираем тело дальше.
      if (!this.refuseBuiltinBase()) {
        const base = this.consume(TokenKind.Identifier, 'expected base class name after extends');
        baseName = base.lexeme;
        baseNameRange = base.range;
        // База с точкой: класс модуля (zoo.Lion) или виджет (gui.Button).
        if (this.match(TokenKind.Dot)) {
          const member = this.consume(TokenKind.Identifier, "expected class name after '.'");
          baseName = `${baseName}.${member.lexeme}`;
          baseNameRange = { start: base.range.start, end: member.range.end };
        }
      }
    }

    const leftBrace = this.consume(TokenKind.LeftBrace, "expected '{' to start class body");
    const members: ClassDeclaration['members'] = [];
    let currentAccess: AccessModifier = 'public';

    while (!this.check(TokenKind.RightBrace) && !this.isAtEnd()) {
      if (this.check(TokenKind.KwPrivate, TokenKind.KwPublic)) {
        const access = this.advance();
        this.consume(TokenKind.Colon, "expected ':' after access modifier");
        currentAccess = access.kind === TokenKind.KwPrivate ? 'private' : 'public';
        continue;
      }

      // Класс-константа: const в теле класса — всегда одна на класс
      // (Hero.MAX_LEVEL), слова static рядом не требуется и не принимается.
      if (this.check(TokenKind.KwConst)) {
        this.advance();
        members.push(this.finishClassFieldDeclaration(this.parseTypeName(), currentAccess, true, true));
        continue;
      }

      let isStatic = this.match(TokenKind.KwStatic);
      // Контракт: слово `contract` перед объявлением метода (по образцу `event`) —
      // метод, который вызывает знак или печать. Статическим он быть не может:
      // `a == b` работает с объектом. Порядок слов не важен — отказ один.
      const contractToken = this.check(TokenKind.KwContract) ? this.advance() : null;
      if (contractToken) {
        const staticAfter = this.match(TokenKind.KwStatic);
        if (isStatic || staticAfter) {
          this.error(contractToken.range, "a contract cannot be static — it works on an object ('a == b', 'a + b')");
          isStatic = false;
        }
        const wrongMember = this.check(TokenKind.KwEvent) ? 'an event'
          : this.check(TokenKind.KwConstructor) ? 'a constructor'
            : this.check(TokenKind.KwConst) ? 'a constant' : null;
        if (wrongMember) {
          this.error(contractToken.range, `'contract' marks a method — ${wrongMember} cannot be a contract`);
        }
      }
      if (isStatic && this.check(TokenKind.KwConst)) {
        this.error(this.peek().range, "class constants are written without 'static' — 'const' alone already means one per class");
        this.advance();
        members.push(this.finishClassFieldDeclaration(this.parseTypeName(), currentAccess, true, true));
        continue;
      }
      if (this.check(TokenKind.KwEvent)) {
        const eventToken = this.advance();
        if (isStatic) {
          this.error(eventToken.range, 'events cannot be static');
        }
        const name = this.consume(TokenKind.Identifier, 'expected event name');
        let parameters: ParameterDeclaration[] = [];
        if (this.match(TokenKind.LeftParen)) {
          parameters = this.parseParameterList();
        }
        for (const parameter of parameters) {
          if (parameter.defaultValue) {
            this.error(parameter.range, 'event parameters cannot have default values');
          }
        }
        const semicolon = this.consume(TokenKind.Semicolon, "expected ';' after event declaration");
        members.push({
          kind: 'ClassEventDeclaration',
          name: name.lexeme,
          nameRange: name.range,
          parameters,
          access: currentAccess,
          range: { start: eventToken.range.start, end: semicolon.range.end },
        });
        continue;
      }
      if (this.check(TokenKind.KwConstructor)) {
        if (isStatic) {
          this.error(this.previous().range, 'constructors cannot be static');
        }
        members.push(this.parseConstructorDeclaration(currentAccess));
        continue;
      }

      if (this.check(TokenKind.Identifier) && this.peek().lexeme === 'destructor') {
        this.error(this.peek().range, 'destructors are not supported yet');
        this.skipUnsupportedClassMember();
        continue;
      }

      if (this.checkTypeStart()) {
        const declaredType = this.parseTypeName();
        if (this.match(TokenKind.KwFunction)) {
          members.push(this.finishClassMethodDeclaration(declaredType, isStatic, currentAccess, contractToken));
        } else {
          if (contractToken) {
            this.error(contractToken.range, "'contract' marks a method — a field cannot be a contract");
          }
          members.push(this.finishClassFieldDeclaration(declaredType, currentAccess, isStatic));
        }
        continue;
      }

      // 'function hit() { ... }' без типа результата: раньше отсюда сыпался
      // каскад «unexpected token» на каждую скобку. Говорим один раз и по делу,
      // после чего разбираем метод как void — остальное тело класса цело.
      if (this.check(TokenKind.KwFunction)) {
        const functionToken = this.peek();
        const name = this.tokens[this.current + 1];
        this.error(
          functionToken.range,
          name && name.kind === TokenKind.Identifier
            ? `method '${name.lexeme}' needs a result type before 'function' — write 'void function ${name.lexeme}()' if it returns nothing`
            : "a method needs a result type before 'function' — write 'void function' if it returns nothing",
        );
        this.advance();
        members.push(this.finishClassMethodDeclaration(
          { kind: 'PrimitiveTypeName', name: 'void', range: functionToken.range },
          isStatic,
          currentAccess,
          contractToken,
        ));
        continue;
      }

      this.error(this.peek().range, `unexpected token ${tokenDisplay(this.peek().kind)} in class body`);
      this.advance();
    }

    const rightBrace = this.consume(TokenKind.RightBrace, "expected '}' to close class body");
    return {
      kind: 'ClassDeclaration',
      name: name.lexeme,
      nameRange: name.range,
      baseName,
      baseNameRange,
      members,
      range: { start: classToken.range.start, end: rightBrace.range.end },
    };
  }

  private finishClassFieldDeclaration(
    declaredType: TypeName,
    access: AccessModifier,
    isStatic = false,
    isConst = false,
  ): ClassFieldDeclaration {
    const fields: ClassFieldDeclaration['fields'] = [];

    do {
      const name = this.consumeName(isConst ? 'expected constant name' : 'expected field name');
      const initializer = this.match(TokenKind.Equal) ? this.parseExpression() : null;
      if (isConst && !initializer) {
        this.error(name.range, `class constant '${name.lexeme}' must have an initializer`);
      }
      fields.push({
        kind: 'FieldDeclarator',
        name: name.lexeme,
        nameRange: name.range,
        initializer,
        range: { start: name.range.start, end: (initializer ?? name).range.end },
      });
    } while (this.match(TokenKind.Comma));

    const semicolon = this.consume(
      TokenKind.Semicolon,
      isConst ? "expected ';' after class constant" : "expected ';' after field declaration",
    );
    return {
      kind: 'ClassFieldDeclaration',
      declaredType,
      fields,
      access,
      isStatic,
      isConst,
      range: { start: declaredType.range.start, end: semicolon.range.end },
    };
  }

  private finishClassMethodDeclaration(
    returnType: TypeName,
    isStatic: boolean,
    access: AccessModifier,
    contractToken: Token | null = null,
  ): ClassMethodDeclaration {
    const name = this.consume(TokenKind.Identifier, 'expected method name');
    this.consume(TokenKind.LeftParen, "expected '(' after method name");
    const parameters = this.parseParameterList();
    const body = this.parseBlock();
    return {
      kind: 'ClassMethodDeclaration',
      returnType,
      name: name.lexeme,
      nameRange: name.range,
      parameters,
      body,
      isStatic,
      isContract: contractToken !== null,
      contractRange: contractToken?.range ?? null,
      access,
      range: { start: (contractToken ?? returnType).range.start, end: body.range.end },
    };
  }

  private parseConstructorDeclaration(access: AccessModifier): ConstructorDeclaration {
    const constructorToken = this.consume(TokenKind.KwConstructor, "expected 'constructor'");
    const name = this.consume(TokenKind.Identifier, 'expected constructor class name');
    this.consume(TokenKind.LeftParen, "expected '(' after constructor name");
    const parameters = this.parseParameterList();
    const body = this.parseBlock();
    return {
      kind: 'ConstructorDeclaration',
      name: name.lexeme,
      nameRange: name.range,
      parameters,
      body,
      access,
      range: { start: constructorToken.range.start, end: body.range.end },
    };
  }

  private parseParameterList(): ParameterDeclaration[] {
    const parameters: ParameterDeclaration[] = [];
    if (!this.check(TokenKind.RightParen)) {
      do {
        parameters.push(this.parseParameterDeclaration());
      } while (this.match(TokenKind.Comma));
    }

    this.consume(TokenKind.RightParen, "expected ')' after parameters");
    return parameters;
  }

  private parseParameterDeclaration(): ParameterDeclaration {
    if (this.match(TokenKind.KwConst)) {
      this.error(this.previous().range, 'const parameters are not supported');
    }
    const paramType = this.parseTypeName();
    const paramName = this.consumeName('expected parameter name');
    const defaultValue = this.match(TokenKind.Equal) ? this.parseExpression() : null;
    return {
      kind: 'ParameterDeclaration',
      paramType,
      name: paramName.lexeme,
      nameRange: paramName.range,
      defaultValue,
      range: { start: paramType.range.start, end: (defaultValue ?? paramName).range.end },
    };
  }

  // Пропускает неподдерживаемое объявление в теле класса целиком:
  // до ';' на верхнем уровне члена или до конца сбалансированного '{...}'.
  private skipUnsupportedClassMember(): void {
    let depth = 0;
    while (!this.isAtEnd()) {
      if (depth === 0 && this.check(TokenKind.Semicolon)) {
        this.advance();
        return;
      }
      if (this.check(TokenKind.RightBrace)) {
        if (depth === 0) return;
        depth -= 1;
        this.advance();
        if (depth === 0) return;
        continue;
      }
      if (this.check(TokenKind.LeftBrace)) depth += 1;
      this.advance();
    }
  }

  private parseExpressionStatement(): ExpressionStatement | AssignmentStatement {
    return this.parseAssignmentOrExpressionStatement(true);
  }

  private parseAssignmentOrExpressionStatement(consumeSemicolon: boolean): ExpressionStatement | AssignmentStatement {
    const expression = this.parseExpression();
    const assignmentOperator = this.matchAssignmentOperator();
    if (assignmentOperator) {
      const value = this.parseExpression();
      const end = consumeSemicolon
        ? this.consume(TokenKind.Semicolon, "expected ';' after assignment").range.end
        : value.range.end;
      return {
        kind: 'AssignmentStatement',
        target: expression,
        operator: this.assignmentOperatorText(assignmentOperator.kind),
        value,
        range: { start: expression.range.start, end },
      };
    }

    const end = consumeSemicolon
      ? this.consume(TokenKind.Semicolon, "expected ';' after expression").range.end
      : expression.range.end;
    return {
      kind: 'ExpressionStatement',
      expression,
      range: { start: expression.range.start, end },
    };
  }

  private matchAssignmentOperator(): Token | null {
    if (this.match(
      TokenKind.Equal,
      TokenKind.PlusEqual,
      TokenKind.MinusEqual,
      TokenKind.StarEqual,
      TokenKind.SlashEqual,
    )) {
      return this.previous();
    }
    return null;
  }

  private assignmentOperatorText(kind: TokenKind): AssignmentStatement['operator'] {
    switch (kind) {
      case TokenKind.PlusEqual:
        return '+=';
      case TokenKind.MinusEqual:
        return '-=';
      case TokenKind.StarEqual:
        return '*=';
      case TokenKind.SlashEqual:
        return '/=';
      default:
        return '=';
    }
  }

  private parseIfStatement(ifToken: Token = this.consume(TokenKind.KwIf, "expected 'if'")): IfStatement {
    this.consume(TokenKind.LeftParen, "expected '(' after if");
    const condition = this.parseCondition();
    this.consume(TokenKind.RightParen, "expected ')' after if condition");
    const thenBranch = this.parseStatement();
    const elseBranch = this.match(TokenKind.KwElse)
      ? this.parseStatement()
      : null;
    return {
      kind: 'IfStatement',
      condition,
      thenBranch,
      elseBranch,
      range: { start: ifToken.range.start, end: (elseBranch ?? thenBranch).range.end },
    };
  }

  private parseTryStatement(): TryStatement {
    const tryToken = this.consume(TokenKind.KwTry, "expected 'try'");
    const tryBlock = this.parseBlock();
    let catchClause: CatchClause | null = null;
    let finallyBlock: BlockStatement | null = null;

    if (this.match(TokenKind.KwCatch)) {
      const catchToken = this.previous();
      let name: string | null = null;
      let nameRange: SourceRange | null = null;

      if (this.match(TokenKind.LeftParen)) {
        const nameToken = this.consume(TokenKind.Identifier, 'expected error variable name inside catch parentheses');
        name = nameToken.lexeme;
        nameRange = nameToken.range;
        this.consume(TokenKind.RightParen, "expected ')' after catch variable name");
      }

      const body = this.parseBlock();
      catchClause = {
        kind: 'CatchClause',
        name,
        nameRange,
        body,
        range: { start: catchToken.range.start, end: body.range.end },
      };
    }

    if (this.match(TokenKind.KwFinally)) {
      finallyBlock = this.parseBlock();
    }

    if (!catchClause && !finallyBlock) {
      this.error(tryToken.range, "'try' must be followed by 'catch' or 'finally'");
    }

    return {
      kind: 'TryStatement',
      tryBlock,
      catchClause,
      finallyBlock,
      range: {
        start: tryToken.range.start,
        end: (finallyBlock ?? catchClause?.body ?? tryBlock).range.end,
      },
    };
  }

  private parseOrphanTryClause(): Statement {
    const token = this.advance();
    const keyword = token.kind === TokenKind.KwCatch ? 'catch' : 'finally';
    this.error(token.range, `'${keyword}' has no matching 'try'`);

    if (token.kind === TokenKind.KwCatch && this.match(TokenKind.LeftParen)) {
      this.consume(TokenKind.Identifier, 'expected error variable name inside catch parentheses');
      this.consume(TokenKind.RightParen, "expected ')' after catch variable name");
    }

    return this.parseBlock();
  }

  private parseWhileStatement(): WhileStatement {
    const whileToken = this.consume(TokenKind.KwWhile, "expected 'while'");
    this.consume(TokenKind.LeftParen, "expected '(' after while");
    const condition = this.parseCondition();
    this.consume(TokenKind.RightParen, "expected ')' after while condition");
    const body = this.parseStatement();
    return {
      kind: 'WhileStatement',
      condition,
      body,
      range: { start: whileToken.range.start, end: body.range.end },
    };
  }

  private parseDoWhileStatement(): DoWhileStatement {
    const doToken = this.consume(TokenKind.KwDo, "expected 'do'");
    const body = this.parseStatement();
    this.consume(TokenKind.KwWhile, "expected 'while' after do body");
    this.consume(TokenKind.LeftParen, "expected '(' after while");
    const condition = this.parseCondition();
    this.consume(TokenKind.RightParen, "expected ')' after do-while condition");
    const semicolon = this.consume(TokenKind.Semicolon, "expected ';' after do-while");
    return {
      kind: 'DoWhileStatement',
      body,
      condition,
      range: { start: doToken.range.start, end: semicolon.range.end },
    };
  }

  private parseForStatement(): ForStatement | BlockStatement {
    const forToken = this.consume(TokenKind.KwFor, "expected 'for'");
    this.consume(TokenKind.LeftParen, "expected '(' after for");

    // «for (string name in names)» / «for (name of names)» — привычка из Python и JS. Цикла по
    // коллекции в языке нет; раньше это давало каскад ошибок про точки с запятой и кавычки
    // без слова о причине (находка 2026-09-18). Говорим одной строкой и съедаем заголовок
    // с телом целиком: тело без объявленной переменной дало бы ещё каскад «not declared».
    const forIn = this.detectForInHeader();
    if (forIn) {
      this.error(forIn.keyword.range, forIn.message);
      this.skipForInHeader();
      const body = this.parseStatement();
      return { kind: 'BlockStatement', statements: [], range: { start: forToken.range.start, end: body.range.end } };
    }

    const initializer = this.parseForInitializer();

    let condition: Expression | null = null;
    if (!this.check(TokenKind.Semicolon)) {
      condition = this.parseCondition();
    }
    this.consume(TokenKind.Semicolon, "expected ';' after for condition");

    let increment: ForClauseStatement | null = null;
    if (!this.check(TokenKind.RightParen)) {
      increment = this.parseAssignmentOrExpressionStatement(false);
    }
    this.consume(TokenKind.RightParen, "expected ')' after for clauses");

    const body = this.parseStatement();
    return {
      kind: 'ForStatement',
      initializer,
      condition,
      increment,
      body,
      range: { start: forToken.range.start, end: body.range.end },
    };
  }

  /** Заголовок for с `in`/`of` вместо трёх частей: до закрывающей скобки нет ни одной точки с
   *  запятой, а перед `in`/`of` стоит имя переменной. Возвращает токен-виновник и текст подсказки. */
  private detectForInHeader(): { keyword: Token; message: string } | null {
    let depth = 0;
    for (let offset = 0; this.current + offset < this.tokens.length; offset += 1) {
      const token = this.tokens[this.current + offset];
      if (token.kind === TokenKind.EndOfFile || token.kind === TokenKind.LeftBrace) return null;
      if (token.kind === TokenKind.Semicolon && depth === 0) return null;
      if (token.kind === TokenKind.LeftParen || token.kind === TokenKind.LeftBracket) depth += 1;
      if (token.kind === TokenKind.RightParen || token.kind === TokenKind.RightBracket) {
        if (depth === 0) return null;
        depth -= 1;
        continue;
      }
      if (depth !== 0 || token.kind !== TokenKind.Identifier || (token.lexeme !== 'in' && token.lexeme !== 'of')) continue;
      const before = offset > 0 ? this.tokens[this.current + offset - 1] : null;
      if (!before || before.kind !== TokenKind.Identifier) return null;
      const after = this.tokens[this.current + offset + 1];
      const items = after && after.kind === TokenKind.Identifier ? after.lexeme : 'items';
      const name = before.lexeme;
      return {
        keyword: token,
        message: `there is no loop over a collection in Idyllium ('for (${name} ${token.lexeme} ${items})') — count with an index instead: for (int i = 0; i < ${items}.length; i = i + 1) { … ${items}[i] … }`,
      };
    }
    return null;
  }

  /** Съедает остаток заголовка for до парной закрывающей скобки. */
  private skipForInHeader(): void {
    let depth = 0;
    while (!this.isAtEnd()) {
      const token = this.peek();
      if (token.kind === TokenKind.LeftParen) depth += 1;
      if (token.kind === TokenKind.RightParen) {
        if (depth === 0) {
          this.advance();
          return;
        }
        depth -= 1;
      }
      if (token.kind === TokenKind.LeftBrace) return;
      this.advance();
    }
  }

  private parseForInitializer(): ForClauseStatement | null {
    if (this.match(TokenKind.Semicolon)) {
      return null;
    }

    if (this.check(TokenKind.KwConst) || this.checkTypeStart()) {
      return this.parseVariableDeclaration();
    }

    return this.parseAssignmentOrExpressionStatement(true);
  }

  private parseBreakStatement(): BreakStatement {
    const token = this.consume(TokenKind.KwBreak, "expected 'break'");
    const semicolon = this.consume(TokenKind.Semicolon, "expected ';' after break");
    return {
      kind: 'BreakStatement',
      range: { start: token.range.start, end: semicolon.range.end },
    };
  }

  private parseContinueStatement(): ContinueStatement {
    const token = this.consume(TokenKind.KwContinue, "expected 'continue'");
    const semicolon = this.consume(TokenKind.Semicolon, "expected ';' after continue");
    return {
      kind: 'ContinueStatement',
      range: { start: token.range.start, end: semicolon.range.end },
    };
  }

  private parseReturnStatement(): ReturnStatement {
    const token = this.consume(TokenKind.KwReturn, "expected 'return'");
    const value = this.check(TokenKind.Semicolon) ? null : this.parseExpression();
    const semicolon = this.consume(TokenKind.Semicolon, "expected ';' after return");
    return {
      kind: 'ReturnStatement',
      value,
      range: { start: token.range.start, end: semicolon.range.end },
    };
  }

  private withExpressionContext(context: ExpressionContext, parse: () => Expression): Expression {
    const previous = this.expressionContext;
    this.expressionContext = context;
    try {
      return parse();
    } finally {
      this.expressionContext = previous;
    }
  }

  private parseCondition(): Expression {
    return this.withExpressionContext('condition', () => this.parseExpression());
  }

  private parseExpression(): Expression {
    if (this.nestingDepth >= Parser.MAX_NESTING_DEPTH) {
      const range = this.peek().range;
      if (!this.depthErrorReported) {
        this.error(range, `the expression is nested more than ${Parser.MAX_NESTING_DEPTH} levels deep — simplify it`);
        this.depthErrorReported = true;
      }
      // Прогресс обязателен: съедаем токен, дальше матрёшку доедят
      // закрывающие скобки вызывающих без новых сообщений.
      if (!this.isAtEnd()) this.advance();
      return { kind: 'LiteralExpression', value: 0, valueType: 'int', range };
    }
    this.nestingDepth = this.nestingDepth + 1;
    try {
      return this.parseOr();
    } finally {
      this.nestingDepth = this.nestingDepth - 1;
    }
  }

  private parseOr(): Expression {
    let expression = this.parseXor();
    while (this.match(TokenKind.KwOr)) {
      const operator = this.previous();
      const right = this.parseXor();
      expression = this.binary(expression, operator, right);
    }
    return expression;
  }

  private parseXor(): Expression {
    let expression = this.parseAnd();
    while (this.match(TokenKind.KwXor)) {
      const operator = this.previous();
      const right = this.parseAnd();
      expression = this.binary(expression, operator, right);
    }
    return expression;
  }

  private parseAnd(): Expression {
    let expression = this.parseEquality();
    while (this.match(TokenKind.KwAnd)) {
      const operator = this.previous();
      const right = this.parseEquality();
      expression = this.binary(expression, operator, right);
    }
    return expression;
  }

  private parseEquality(): Expression {
    let expression = this.parseComparison();
    while (this.match(TokenKind.EqualEqual, TokenKind.BangEqual)
      || (this.expressionContext === 'condition' && this.match(TokenKind.Equal))) {
      const operator = this.previous();
      if (operator.kind === TokenKind.Equal) {
        this.error(operator.range, "assignment '=' is not allowed in a condition — did you mean '==' ?");
      }
      const right = this.parseComparison();
      expression = this.binary(expression, operator, right);
    }
    return expression;
  }

  private parseComparison(): Expression {
    let expression = this.parseTerm();
    while (this.match(TokenKind.Less, TokenKind.LessEqual, TokenKind.Greater, TokenKind.GreaterEqual)) {
      const operator = this.previous();
      const right = this.parseTerm();
      expression = this.binary(expression, operator, right);
    }
    return expression;
  }

  private parseTerm(): Expression {
    let expression = this.parseFactor();
    while (this.match(TokenKind.Plus, TokenKind.Minus)) {
      const operator = this.previous();
      const right = this.parseFactor();
      expression = this.binary(expression, operator, right);
    }
    return expression;
  }

  private parseFactor(): Expression {
    let expression = this.parseUnary();
    while (this.match(TokenKind.Star, TokenKind.Slash)) {
      const operator = this.previous();
      const right = this.parseUnary();
      expression = this.binary(expression, operator, right);
    }
    return expression;
  }

  private parseUnary(): Expression {
    if (this.match(TokenKind.Minus, TokenKind.KwNot)) {
      const operator = this.previous();
      const operand = this.parseUnary();
      return {
        kind: 'UnaryExpression',
        operator: operator.kind === TokenKind.KwNot ? 'not' : '-',
        operand,
        range: { start: operator.range.start, end: operand.range.end },
      } satisfies UnaryExpression;
    }
    return this.parseCall();
  }

  private parseCall(): Expression {
    let expression = this.parsePrimary();

    while (true) {
      if (this.match(TokenKind.Dot)) {
        const name = this.consume(TokenKind.Identifier, "expected member name after '.'");
        expression = {
          kind: 'MemberExpression',
          object: expression,
          name: name.lexeme,
          nameRange: name.range,
          range: { start: expression.range.start, end: name.range.end },
        } satisfies MemberExpression;
        continue;
      }

      if (this.match(TokenKind.LeftParen)) {
        const args: CallArgument[] = [];
        if (!this.check(TokenKind.RightParen)) {
          do {
            args.push(this.parseCallArgument());
          } while (this.match(TokenKind.Comma));
        }
        const rightParen = this.consume(TokenKind.RightParen, "expected ')' after arguments");
        expression = {
          kind: 'CallExpression',
          callee: expression,
          args,
          range: { start: expression.range.start, end: rightParen.range.end },
        } satisfies CallExpression;
        continue;
      }

      if (this.match(TokenKind.LeftBracket)) {
        const index = this.parseExpression();
        const rightBracket = this.consume(TokenKind.RightBracket, "expected ']' after array index");
        expression = {
          kind: 'IndexExpression',
          object: expression,
          index,
          range: { start: expression.range.start, end: rightBracket.range.end },
        } satisfies IndexExpression;
        continue;
      }

      break;
    }

    return expression;
  }

  private parsePrimary(): Expression {
    if (this.checkTypeStart()) {
      const returnType = this.parseTypeName();
      if (!this.match(TokenKind.KwFunction)) {
        // Несколько голых слов подряд («введите радиус круга») — почти
        // всегда детский текст без кавычек, а не опечатка в колбэке; жаргон
        // «callback return type» здесь только пугал (улов child_programs,
        // 2026-08-29). Цепочка слов поглощается, чтобы не тянуть каскад
        // ошибок восстановления.
        if (returnType.kind === 'ClassTypeName' && this.check(TokenKind.Identifier)) {
          const words = [returnType.name];
          let end = returnType.range.end;
          while (this.check(TokenKind.Identifier) && words.length < 6) {
            const word = this.advance();
            words.push(word.lexeme);
            end = word.range.end;
          }
          const phrase = words.join(' ') + (this.check(TokenKind.Identifier) ? '…' : '');
          const range = { start: returnType.range.start, end };
          this.error(range, `text needs quotes — did you mean "${phrase}"?`);
          return {
            kind: 'LiteralExpression',
            value: 0,
            valueType: 'int',
            range,
          };
        }
        // Ритуальное «int a» посреди выражения — «if (int a > 0)» — это не
        // колбэк, а повторное объявление (улов методистов по историям про
        // tkinter, 2026-08-29). Имя поглощается и выражение продолжается
        // с него — без каскада восстановления.
        if (this.check(TokenKind.Identifier)) {
          const name = this.advance();
          const range = { start: returnType.range.start, end: name.range.end };
          this.error(range, `a type is not needed here — did you mean just '${name.lexeme}'?`);
          return {
            kind: 'IdentifierExpression',
            name: name.lexeme,
            range,
          };
        }
        this.error(returnType.range, "expected 'function' after callback return type");
        return {
          kind: 'LiteralExpression',
          value: 0,
          valueType: 'int',
          range: returnType.range,
        };
      }
      // Вложенная функция может содержать свои присваивания и условия.
      return this.withExpressionContext('value', () => this.finishFunctionExpression(returnType));
    }

    if (this.match(TokenKind.IntLiteral)) {
      return this.literal(this.previous(), 'int');
    }
    if (this.match(TokenKind.FloatLiteral)) {
      return this.literal(this.previous(), 'float');
    }
    if (this.match(TokenKind.StringLiteral)) {
      return this.literal(this.previous(), 'string');
    }
    if (this.match(TokenKind.CharLiteral)) {
      return this.literal(this.previous(), 'char');
    }
    if (this.match(TokenKind.KwTrue, TokenKind.KwFalse)) {
      return this.literal(this.previous(), 'bool');
    }
    if (this.match(TokenKind.KwNull)) {
      return this.literal(this.previous(), 'null');
    }
    if (this.match(TokenKind.LeftBracket)) {
      const leftBracket = this.previous();
      const elements: Expression[] = [];
      if (!this.check(TokenKind.RightBracket)) {
        do {
          elements.push(this.parseExpression());
        } while (this.match(TokenKind.Comma));
      }
      const rightBracket = this.consume(TokenKind.RightBracket, "expected ']' after array literal");
      return {
        kind: 'ArrayLiteralExpression',
        elements,
        range: { start: leftBracket.range.start, end: rightBracket.range.end },
      } satisfies ArrayLiteralExpression;
    }
    if (this.match(TokenKind.LeftBrace)) {
      // Фигурные скобки в позиции выражения (в начале оператора «{» — блок):
      // `{}` — пустая коллекция по объявленному типу; `{k: v, …}` — словарь;
      // `{a, b, …}` — множество. Развилка — по знаку после первого выражения.
      const leftBrace = this.previous();
      if (this.match(TokenKind.RightBrace)) {
        return {
          kind: 'EmptyBraceLiteral',
          range: { start: leftBrace.range.start, end: this.previous().range.end },
        } satisfies EmptyBraceLiteral;
      }
      const first = this.parseExpression();
      if (this.match(TokenKind.Colon)) {
        const entries: MapLiteralEntry[] = [];
        let key = first;
        for (;;) {
          const value = this.parseExpression();
          entries.push({ key, value, range: { start: key.range.start, end: value.range.end } });
          if (!this.match(TokenKind.Comma)) break;
          key = this.parseExpression();
          this.consume(TokenKind.Colon, "expected ':' between map key and value");
        }
        const rightBrace = this.consume(TokenKind.RightBrace, "expected '}' after map literal");
        return {
          kind: 'MapLiteralExpression',
          entries,
          range: { start: leftBrace.range.start, end: rightBrace.range.end },
        } satisfies MapLiteralExpression;
      }
      const elements: Expression[] = [first];
      while (this.match(TokenKind.Comma)) {
        elements.push(this.parseExpression());
      }
      const rightBrace = this.consume(TokenKind.RightBrace, "expected '}' after set literal");
      return {
        kind: 'SetLiteralExpression',
        elements,
        range: { start: leftBrace.range.start, end: rightBrace.range.end },
      } satisfies SetLiteralExpression;
    }
    if (this.match(TokenKind.Identifier, TokenKind.KwDiv, TokenKind.KwMod, TokenKind.KwThis)) {
      const token = this.previous();
      return {
        kind: 'IdentifierExpression',
        name: token.lexeme,
        range: token.range,
      } satisfies IdentifierExpression;
    }
    if (this.match(TokenKind.LeftParen)) {
      const expression = this.parseExpression();
      const rightParen = this.consume(TokenKind.RightParen, "expected ')' after expression");
      return {
        ...expression,
        range: { start: expression.range.start, end: rightParen.range.end },
      };
    }

    this.hintIncrementDecrement();
    const token = this.advance();
    this.error(token.range, `expected expression, got ${tokenDisplay(token.kind)}`);
    return {
      kind: 'LiteralExpression',
      value: 0,
      valueType: 'int',
      range: token.range,
    };
  }

  private finishFunctionExpression(returnType: TypeName): FunctionExpression {
    this.consume(TokenKind.LeftParen, "expected '(' after function");
    const parameters = this.parseParameterList();
    const body = this.parseBlock();
    return {
      kind: 'FunctionExpression',
      returnType,
      parameters,
      body,
      range: { start: returnType.range.start, end: body.range.end },
    };
  }

  private literal(token: Token, valueType: LiteralExpression['valueType']): LiteralExpression {
    return {
      kind: 'LiteralExpression',
      value: token.literal as string | number | boolean | null,
      valueType,
      sourceText: token.lexeme,
      range: token.range,
    };
  }

  private binary(left: Expression, operator: Token, right: Expression): Expression {
    this.expressionNodes = this.expressionNodes + 1;
    if (this.expressionNodes > Parser.MAX_EXPRESSION_NODES) {
      if (!this.chainErrorReported) {
        this.chainErrorReported = true;
        this.error(
          operator.range,
          `the expression chains more than ${Parser.MAX_EXPRESSION_NODES} operations — split it into steps`,
        );
      }
      // Дерево дальше не растёт: возвращаем левую часть, чтобы обходы
      // компилятора не утонули в матрёшке, о которой уже сказано.
      return left;
    }
    return {
      kind: 'BinaryExpression',
      operator: this.operatorText(operator.kind),
      left,
      right,
      range: { start: left.range.start, end: right.range.end },
    };
  }

  private operatorText(kind: TokenKind): BinaryExpression['operator'] {
    switch (kind) {
      case TokenKind.Plus:
        return '+';
      case TokenKind.Minus:
        return '-';
      case TokenKind.Star:
        return '*';
      case TokenKind.Slash:
        return '/';
      case TokenKind.Equal: // восстановление после опечатки в условии
      case TokenKind.EqualEqual:
        return '==';
      case TokenKind.BangEqual:
        return '!=';
      case TokenKind.Less:
        return '<';
      case TokenKind.LessEqual:
        return '<=';
      case TokenKind.Greater:
        return '>';
      case TokenKind.GreaterEqual:
        return '>=';
      case TokenKind.KwAnd:
        return 'and';
      case TokenKind.KwXor:
        return 'xor';
      case TokenKind.KwOr:
        return 'or';
      default:
        return '+';
    }
  }

  private parseTypeName(): TypeName {
    const start = this.peek();
    if (this.match(TokenKind.KwArray, TokenKind.KwDynArray)) {
      const keyword = this.previous();
      const dynamic = keyword.kind === TokenKind.KwDynArray;
      this.consume(TokenKind.Less, "expected '<' after array type name");
      const elementType = this.parseTypeName();
      let size: number | null = null;

      let sizeName: string | null = null;
      let sizeExpression: Expression | null = null;
      let sizeRange: SourceRange | null = null;
      if (dynamic) {
        this.consume(TokenKind.Greater, "expected '>' after dyn_array element type");
      } else {
        this.consume(TokenKind.Comma, "expected ',' after array element type");
        const sizeStart = this.current;
        if (this.check(TokenKind.Identifier)) {
          // Размер именованной константой: array<int, L> — или классовой,
          // через точку: array<int, Hero.MAX_LEVEL>.
          const nameToken = this.advance();
          sizeName = nameToken.lexeme;
          sizeRange = nameToken.range;
          if (this.match(TokenKind.Dot)) {
            const memberToken = this.consume(TokenKind.Identifier, 'expected constant name after \'.\'');
            sizeName = `${sizeName}.${memberToken.lexeme}`;
            sizeRange = { start: nameToken.range.start, end: memberToken.range.end };
          }
        } else {
          const sizeToken = this.consume(TokenKind.IntLiteral, 'expected array size (an integer or a named constant)');
          size = typeof sizeToken.literal === 'number' ? sizeToken.literal : 0;
        }
        // Размер-выражение: array<int, SIZE*SIZE>. Одиночное имя или число уже
        // разобраны выше — если сразу за ними стоит не '>', значит это часть
        // выражения; перечитываем размер целиком. Уровень parseTerm ('+ - * /')
        // взят намеренно: разбор сравнений съел бы закрывающее '>'.
        if (!this.check(TokenKind.Greater)) {
          this.current = sizeStart;
          size = null;
          sizeName = null;
          sizeExpression = this.parseTerm();
          sizeRange = sizeExpression.range;
        }
        this.consume(TokenKind.Greater, "expected '>' after array size");
      }

      return {
        kind: 'ArrayTypeName',
        elementType,
        size,
        sizeName,
        sizeExpression,
        sizeRange,
        dynamic,
        range: { start: start.range.start, end: this.previous().range.end },
      } satisfies ArrayTypeNameNode;
    }

    if (this.match(TokenKind.KwMap)) {
      // map<K, V> — всегда два параметра, форма читается как фраза «из K в V».
      this.consume(TokenKind.Less, "map needs two type parameters — write map<string, int>");
      const keyType = this.parseTypeName();
      this.consume(TokenKind.Comma, "map needs two type parameters — write map<string, int>");
      const valueType = this.parseTypeName();
      this.consume(TokenKind.Greater, "expected '>' after map value type");
      return {
        kind: 'MapTypeName',
        keyType,
        valueType,
        range: { start: start.range.start, end: this.previous().range.end },
      } satisfies MapTypeNameNode;
    }

    if (this.checkTypeKeyword()) {
      const token = this.advance();
      return {
        kind: 'PrimitiveTypeName',
        name: this.typeNameFromToken(token.kind),
        range: token.range,
      };
    }

    if (this.checkSetTypeStart()) {
      this.advance();
      this.consume(TokenKind.Less, 'set needs a type parameter — write set<int>');
      const elementType = this.parseTypeName();
      this.consume(TokenKind.Greater, "expected '>' after set element type");
      return {
        kind: 'SetTypeName',
        elementType,
        range: { start: start.range.start, end: this.previous().range.end },
      } satisfies SetTypeNameNode;
    }

    const moduleToken = this.consume(TokenKind.Identifier, 'expected type name');
    if (!this.match(TokenKind.Dot)) {
      return {
        kind: 'ClassTypeName',
        name: moduleToken.lexeme,
        nameRange: moduleToken.range,
        range: moduleToken.range,
      } satisfies ClassTypeNameNode;
    }
    const nameToken = this.consume(TokenKind.Identifier, 'expected type name after module name');
    return {
      kind: 'QualifiedTypeName',
      moduleName: moduleToken.lexeme,
      moduleNameRange: moduleToken.range,
      name: nameToken.lexeme,
      nameRange: nameToken.range,
      range: { start: start.range.start, end: nameToken.range.end },
    };
  }

  private typeNameFromToken(kind: TokenKind): PrimitiveTypeName {
    switch (kind) {
      case TokenKind.KwInt:
        return 'int';
      case TokenKind.KwFloat:
        return 'float';
      case TokenKind.KwString:
        return 'string';
      case TokenKind.KwChar:
        return 'char';
      case TokenKind.KwBool:
        return 'bool';
      case TokenKind.KwVoid:
        return 'void';
      default:
        return 'void';
    }
  }

  private checkTypeKeyword(): boolean {
    return this.check(
      TokenKind.KwInt,
      TokenKind.KwFloat,
      TokenKind.KwString,
      TokenKind.KwChar,
      TokenKind.KwBool,
      TokenKind.KwVoid,
    );
  }

  /**
   * `class Money extends int` — встроенный тип базой быть не может. Говорим это
   * одной строкой и пропускаем сам тип (с его <…>), чтобы тело класса разобралось
   * как обычно: раньше здесь сыпался каскад «expected base class name / '{' / field name…».
   */
  private refuseBuiltinBase(): boolean {
    const builtin = this.check(
      TokenKind.KwInt, TokenKind.KwFloat, TokenKind.KwString, TokenKind.KwChar, TokenKind.KwBool, TokenKind.KwVoid,
      TokenKind.KwArray, TokenKind.KwDynArray, TokenKind.KwMap,
    ) || this.checkSetTypeStart();
    if (!builtin) return false;
    const token = this.advance();
    this.error(
      token.range,
      `cannot inherit from built-in type '${token.lexeme}' — keep a value of this type inside the class as a field instead`,
    );
    if (this.check(TokenKind.Less)) {
      let depth = 0;
      while (!this.isAtEnd() && !this.check(TokenKind.LeftBrace)) {
        const kind = this.advance().kind;
        if (kind === TokenKind.Less) depth += 1;
        if (kind === TokenKind.Greater && (depth -= 1) === 0) break;
      }
    }
    return true;
  }

  /** `set` — контекстное слово: тип только в форме `set<T>` (json.Object.set
   *  и прочие методы с этим именем живут как ни в чём не бывало). */
  private checkSetTypeStart(): boolean {
    return this.check(TokenKind.Identifier) && this.peek().lexeme === 'set' && this.checkNext(TokenKind.Less);
  }

  private checkTypeStart(): boolean {
    return this.checkTypeKeyword()
      || this.check(TokenKind.KwArray, TokenKind.KwDynArray, TokenKind.KwMap)
      || this.checkSetTypeStart()
      || (
        this.check(TokenKind.Identifier)
        && this.checkNext(TokenKind.Dot)
        && this.checkAhead(2, TokenKind.Identifier)
        && (this.checkAhead(3, TokenKind.Identifier) || this.checkAhead(3, TokenKind.KwFunction) || this.keywordAsNameAhead(3))
      )
      || (
        this.check(TokenKind.Identifier)
        && (this.checkNext(TokenKind.Identifier) || this.checkNext(TokenKind.KwFunction) || this.keywordAsNameAhead(1))
      );
  }

  /** `http.Response map = …`, `Hero event;` — ключевое слово на месте ИМЕНИ переменной: это всё ещё
   *  объявление, и consumeName скажет об этом одной строкой (раньше — каскад из семи ошибок). */
  private keywordAsNameAhead(offset: number): boolean {
    const token = this.tokens[this.current + offset];
    if (!token || keywordDisplay(token.kind) === undefined || token.kind === TokenKind.KwFunction) return false;
    return this.checkAhead(offset + 1, TokenKind.Equal, TokenKind.Semicolon);
  }

  private parseArgumentListAfterLeftParen(): CallArgument[] {
    const args: CallArgument[] = [];
    if (!this.check(TokenKind.RightParen)) {
      do {
        args.push(this.parseCallArgument());
      } while (this.match(TokenKind.Comma));
    }
    this.consume(TokenKind.RightParen, "expected ')' after arguments");
    return args;
  }

  private parseCallArgument(): CallArgument {
    if (this.check(TokenKind.Identifier) && this.checkNext(TokenKind.Equal)) {
      const name = this.advance();
      this.consume(TokenKind.Equal, "expected '=' after argument name");
      const value = this.parseExpression();
      return {
        kind: 'CallArgument',
        name: name.lexeme,
        nameRange: name.range,
        value,
        range: { start: name.range.start, end: value.range.end },
      };
    }

    const value = this.parseExpression();
    return {
      kind: 'CallArgument',
      name: null,
      nameRange: null,
      value,
      range: value.range,
    };
  }

  private match(...kinds: TokenKind[]): boolean {
    if (!this.check(...kinds)) return false;
    this.advance();
    return true;
  }

  private consume(kind: TokenKind, message: string): Token {
    if (this.check(kind)) return this.advance();
    this.hintBeforeConsumeError(kind);
    this.error(this.peek().range, message);
    return {
      kind,
      lexeme: '',
      literal: null,
      range: this.peek().range,
    };
  }

  /** Как consume(Identifier, …), но про ключевое слово говорит прямо. */
  private consumeName(message: string): Token {
    const keyword = keywordDisplay(this.peek().kind);
    if (keyword !== undefined) {
      const token = this.peek();
      this.error(token.range, `'${keyword}' is a keyword and cannot be used as a name`);
      // Слово явно стоит на месте имени (`int event = 5;`) — съедаем его, и
      // объявление разбирается дальше без каскада «expected ';' / expected expression».
      const continues = this.checkAhead(
        1, TokenKind.Equal, TokenKind.Semicolon, TokenKind.Comma, TokenKind.LeftParen, TokenKind.RightParen, TokenKind.LeftBracket,
      );
      if (continues) this.advance();
      return {
        kind: TokenKind.Identifier,
        lexeme: continues ? token.lexeme : '',
        literal: null,
        range: token.range,
      };
    }
    return this.consume(TokenKind.Identifier, message);
  }

  /** Подсказки перед стандартным «expected …»: лавину не убираем, но первой
   *  строкой называем настоящую причину. */
  private hintBeforeConsumeError(expected: TokenKind): void {
    const current = this.peek();
    const prev = this.tokens[this.current - 1];
    if (prev === undefined) return;

    // Кавычка внутри строки: следующий токен стоит к строке ВПЛОТНУЮ —
    // легальный код так выглядеть не может. Несколько провалившихся consume
    // на одной позиции дают одну подсказку, не хор.
    if (prev.kind === TokenKind.StringLiteral && this.adjacentTokens(prev, current)) {
      if (this.quoteHintAt !== this.current) {
        this.quoteHintAt = this.current;
        this.error(current.range, 'to put a quote inside a string, write \\" (e.g. "she said \\"hi\\"")');
      }
      return;
    }

    // Десятичная запятая: «3,14» там, где ждали ';'. Ограничение на ';'
    // отсекает честные запятые аргументов и индексов.
    if (expected === TokenKind.Semicolon && current.kind === TokenKind.Comma) {
      const next = this.tokens[this.current + 1];
      if (
        (prev.kind === TokenKind.IntLiteral || prev.kind === TokenKind.FloatLiteral) &&
        next !== undefined &&
        next.kind === TokenKind.IntLiteral &&
        this.adjacentTokens(prev, current) &&
        this.adjacentTokens(current, next)
      ) {
        this.error(current.range, `decimal numbers use a dot, not a comma: write ${prev.lexeme}.${next.lexeme}`);
      }
    }
  }

  // 'x++' роняет разбор на втором '+', а 'x--' съедается как 'x - (-…)' и
  // роняет его на первом токене после пары минусов — ловим обе картины.
  private hintIncrementDecrement(): void {
    const current = this.peek();
    const prev = this.tokens[this.current - 1];
    if (prev === undefined) return;
    if (current.kind === TokenKind.Plus && prev.kind === TokenKind.Plus && this.adjacentTokens(prev, current)) {
      const before = this.tokens[this.current - 2];
      const name = before !== undefined && before.kind === TokenKind.Identifier ? before.lexeme : 'x';
      this.error(current.range, `'++' is not an Idyllium operator — write '${name} = ${name} + 1'`);
      return;
    }
    const prev2 = this.tokens[this.current - 2];
    if (
      prev2 !== undefined &&
      prev.kind === TokenKind.Minus &&
      prev2.kind === TokenKind.Minus &&
      this.adjacentTokens(prev2, prev)
    ) {
      const before = this.tokens[this.current - 3];
      const name = before !== undefined && before.kind === TokenKind.Identifier ? before.lexeme : 'x';
      this.error(prev.range, `'--' is not an Idyllium operator — write '${name} = ${name} - 1'`);
    }
  }

  private adjacentTokens(a: Token, b: Token): boolean {
    return a.range.end.line === b.range.start.line && a.range.end.column === b.range.start.column;
  }

  private check(...kinds: TokenKind[]): boolean {
    if (this.isAtEnd()) return kinds.includes(TokenKind.EndOfFile);
    return kinds.includes(this.peek().kind);
  }

  private checkNext(kind: TokenKind): boolean {
    return this.checkAhead(1, kind);
  }

  private checkAhead(offset: number, ...kinds: TokenKind[]): boolean {
    if (this.current + offset >= this.tokens.length) return false;
    return kinds.includes(this.tokens[this.current + offset].kind);
  }

  private advance(): Token {
    if (!this.isAtEnd()) this.current++;
    return this.previous();
  }

  private isAtEnd(): boolean {
    return this.peek().kind === TokenKind.EndOfFile;
  }

  private peek(): Token {
    return this.tokens[this.current];
  }

  private previous(): Token {
    return this.tokens[this.current - 1];
  }

  private error(range: SourceRange, message: string): void {
    // После ошибки о превышении глубины остальной разбор — заведомо руины
    // той же матрёшки: каскад из тысяч «expected ')'» только хоронил бы
    // главную строку. Про бомбу сказано один раз — дальше молчим.
    if (this.depthErrorReported) return;
    this.diagnostics.error(range, message);
  }
}
