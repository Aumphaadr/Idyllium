import { ANY_TYPE, BOOL, CHAR, COLOR, FLOAT, INT, MATH_COMPLEX, QualifiedType, STRING, TypeRef, VOID, arrayType, qualified, typeToString } from '../types';

export interface ParameterSpec {
  readonly name: string;
  readonly type: TypeRef;
  readonly acceptedTypes?: readonly TypeRef[];
  readonly acceptedDescription?: string;
  readonly exactType?: boolean;
  readonly defaultValue?: string;
  /** ANY-параметр, которому нельзя передавать объекты пользовательских классов (json.Value). */
  readonly rejectsClassObjects?: boolean;
}

export interface FunctionSpec {
  readonly name: string;
  readonly parameters: readonly ParameterSpec[];
  readonly returnType: TypeRef;
  readonly minArguments?: number;
  readonly variadic?: boolean;
  readonly variadicTypes?: readonly TypeRef[];
  readonly documentation?: string;
  readonly runtimeName?: string;
  /**
   * Функция печатает/преобразует значения в текст: объекты пользовательских
   * классов допускаются только с публичным `contract string function to_string()`.
   */
  readonly printsValues?: boolean;
  /**
   * Типовое правило результата, которое не выразить одним returnType.
   * Интерпретируется семантикой (ruleAdjustedReturnType) — вместо прежних
   * захардкоженных по именам спец-веток:
   * - 'int-without-digits' — int при одном аргументе, float при двух
   *   (math.round/floor/ceil c необязательным digits);
   * - 'match-integer-argument' — тип повторяет «целочисленность» аргумента
   *   (math.abs);
   * - 'int-when-all-integer-numeric' — все аргументы числовые (иначе своя
   *   ошибка), int только если все целые (math.clamp);
   * - 'numeric-array-aggregate' — аргумент: числовой массив (иначе свои
   *   ошибки); тип — элемент массива, либо returnType, когда он не ANY (avg);
   * - 'element-of-collection' — string даёт char, array<T> даёт T
   *   (random.choose_from).
   */
  readonly returnTypeRule?:
    | 'int-without-digits'
    | 'match-integer-argument'
    | 'int-when-all-integer-numeric'
    | 'numeric-array-aggregate'
    | 'element-of-collection'
    | 'same-as-argument'
    /** math.sqrt(z) и родня: комплексный аргумент — комплексный результат, иначе объявленный. */
    | 'complex-when-complex-argument';
  /**
   * Выброшенный результат этой функции — предупреждение: вызов строкой-соло
   * заведомо бессмыслен (random.shuffle возвращает копию — привет питоньей
   * привычке in-place). Библиотека в целом результат ронять вправе.
   */
  readonly resultMustBeUsed?: boolean;
  /**
   * Прямой рантайм-вызов для кодогена — вместо прежних захардкоженных по
   * именам эмитов. target — путь внутри $rt; shape — форма аргументов:
   * 'args' — только аргументы; 'args-context' — аргументы, затем file и line;
   * 'context-only' — только file и line; 'context-first' — file, line, затем
   * аргументы.
   */
  readonly codegen?: {
    readonly target: string;
    readonly shape: 'args' | 'args-context' | 'context-only' | 'context-first';
  };
}

export interface ConstantSpec {
  readonly name: string;
  readonly type: TypeRef;
  readonly documentation?: string;
}

export interface PropertySpec {
  readonly name: string;
  readonly type: TypeRef;
  readonly readonly?: boolean;
  readonly documentation?: string;
  readonly callbacks?: readonly CallbackSpec[];
}

export interface CallbackSpec {
  readonly parameters: readonly TypeRef[];
  readonly returnType: TypeRef;
}

export interface TypeSpec {
  readonly name: string;
  readonly baseType?: QualifiedType;
  readonly acceptsNull: boolean;
  readonly properties: ReadonlyMap<string, PropertySpec>;
  readonly methods: ReadonlyMap<string, FunctionSpec>;
  /** Выражение дефолтного значения в кодогене (например, прозрачный цвет). */
  readonly codegenDefault?: string;
}

export interface ModuleSpec {
  readonly name: string;
  readonly functions: ReadonlyMap<string, FunctionSpec>;
  readonly constants: ReadonlyMap<string, ConstantSpec>;
  readonly types: ReadonlyMap<string, TypeSpec>;
}

export interface CompletionItem {
  readonly name: string;
  readonly kind: 'module' | 'function' | 'constant' | 'type' | 'property' | 'method' | 'parameter' | 'variable';
  readonly detail: string;
}

export class StandardLibraryRegistry {
  private readonly modules = new Map<string, ModuleSpec>();
  private readonly globals = new Map<string, FunctionSpec>();

  registerModule(module: ModuleSpec): void {
    this.modules.set(module.name, module);
  }

  registerGlobalFunction(spec: FunctionSpec): void {
    this.globals.set(spec.name, spec);
  }

  hasModule(name: string): boolean {
    return this.modules.has(name);
  }

  /** Копия реестра с урезанным набором библиотек (embed-юниты: только
   *  консольные). Глобальные функции остаются все. */
  restrictedTo(moduleNames: Iterable<string>): StandardLibraryRegistry {
    const allowed = new Set(moduleNames);
    const copy = new StandardLibraryRegistry();
    for (const [name, module] of this.modules) {
      if (allowed.has(name)) copy.registerModule(module);
    }
    for (const spec of this.globals.values()) copy.registerGlobalFunction(spec);
    return copy;
  }

  getModule(name: string): ModuleSpec | undefined {
    return this.modules.get(name);
  }

  getModuleFunction(moduleName: string, functionName: string): FunctionSpec | undefined {
    return this.modules.get(moduleName)?.functions.get(functionName);
  }

  hasQualifiedType(moduleName: string, typeName: string): boolean {
    return this.modules.get(moduleName)?.types.has(typeName) ?? false;
  }

  getQualifiedType(moduleName: string, typeName: string): TypeSpec | undefined {
    return this.modules.get(moduleName)?.types.get(typeName);
  }

  getTypeProperty(type: TypeRef, propertyName: string): PropertySpec | undefined {
    if (type.kind !== 'qualified') return undefined;
    return this.findTypeProperty(type, propertyName, new Set());
  }

  getTypeMethod(type: TypeRef, methodName: string): FunctionSpec | undefined {
    if (type.kind !== 'qualified') return undefined;
    return this.findTypeMethod(type, methodName, new Set());
  }

  listTypeMembers(type: TypeRef): CompletionItem[] {
    if (type.kind !== 'qualified') return [];
    const members = new Map<string, CompletionItem>();
    this.collectTypeMembers(type, members, new Set());
    return [...members.values()].sort((left, right) => left.name.localeCompare(right.name));
  }

  typeExtends(child: TypeRef, parent: TypeRef): boolean {
    if (child.kind !== 'qualified' || parent.kind !== 'qualified') return false;
    return this.qualifiedTypeExtends(child, parent, new Set());
  }

  typeAcceptsNull(type: TypeRef): boolean {
    if (type.kind !== 'qualified') return false;
    return this.getQualifiedType(type.moduleName, type.name)?.acceptsNull ?? false;
  }

  getGlobalFunction(name: string): FunctionSpec | undefined {
    return this.globals.get(name);
  }

  listModules(): CompletionItem[] {
    return [...this.modules.values()].map((module) => ({
      name: module.name,
      kind: 'module',
      detail: `module ${module.name}`,
    }));
  }

  listModuleSpecs(): readonly ModuleSpec[] {
    return [...this.modules.values()].sort((left, right) => left.name.localeCompare(right.name));
  }

  listGlobalFunctions(): readonly FunctionSpec[] {
    return [...this.globals.values()].sort((left, right) => left.name.localeCompare(right.name));
  }

  listModuleMembers(moduleName: string): CompletionItem[] {
    const module = this.modules.get(moduleName);
    if (!module) return [];

    const functions = [...module.functions.values()].map((fn) => ({
      name: fn.name,
      kind: 'function' as const,
      detail: signatureDetail(fn),
    }));
    const constants = [...module.constants.values()].map((constant) => ({
      name: constant.name,
      kind: 'constant' as const,
      detail: `${constant.name}: ${typeToString(constant.type)}`,
    }));
    const types = [...module.types.values()].map((typeSpec) => ({
      name: typeSpec.name,
      kind: 'type' as const,
      detail: `type ${moduleName}.${typeSpec.name}`,
    }));

    return [...types, ...constants, ...functions].sort((left, right) => left.name.localeCompare(right.name));
  }

  private findTypeProperty(type: QualifiedType, propertyName: string, seen: Set<string>): PropertySpec | undefined {
    const typeSpec = this.getQualifiedType(type.moduleName, type.name);
    if (!typeSpec) return undefined;
    const own = typeSpec.properties.get(propertyName);
    if (own) return own;
    if (!typeSpec.baseType) return undefined;

    const key = qualifiedTypeKey(typeSpec.baseType);
    if (seen.has(key)) return undefined;
    seen.add(key);
    return this.findTypeProperty(typeSpec.baseType, propertyName, seen);
  }

  private findTypeMethod(type: QualifiedType, methodName: string, seen: Set<string>): FunctionSpec | undefined {
    const typeSpec = this.getQualifiedType(type.moduleName, type.name);
    if (!typeSpec) return undefined;
    const own = typeSpec.methods.get(methodName);
    if (own) return own;
    if (!typeSpec.baseType) return undefined;

    const key = qualifiedTypeKey(typeSpec.baseType);
    if (seen.has(key)) return undefined;
    seen.add(key);
    return this.findTypeMethod(typeSpec.baseType, methodName, seen);
  }

  private qualifiedTypeExtends(child: QualifiedType, parent: QualifiedType, seen: Set<string>): boolean {
    const typeSpec = this.getQualifiedType(child.moduleName, child.name);
    if (!typeSpec?.baseType) return false;
    const base = typeSpec.baseType;
    if (base.moduleName === parent.moduleName && base.name === parent.name) return true;

    const key = qualifiedTypeKey(base);
    if (seen.has(key)) return false;
    seen.add(key);
    return this.qualifiedTypeExtends(base, parent, seen);
  }

  private collectTypeMembers(type: QualifiedType, members: Map<string, CompletionItem>, seen: Set<string>): void {
    const key = qualifiedTypeKey(type);
    if (seen.has(key)) return;
    seen.add(key);

    const typeSpec = this.getQualifiedType(type.moduleName, type.name);
    if (!typeSpec) return;

    if (typeSpec.baseType) {
      this.collectTypeMembers(typeSpec.baseType, members, seen);
    }

    for (const property of typeSpec.properties.values()) {
      members.set(property.name, {
        name: property.name,
        kind: 'property',
        detail: `${property.name}: ${typeToString(property.type)}`,
      });
    }

    for (const method of typeSpec.methods.values()) {
      members.set(method.name, {
        name: method.name,
        kind: 'method',
        detail: signatureDetail(method),
      });
    }
  }
}

export function createDefaultStandardLibrary(): StandardLibraryRegistry {
  const registry = new StandardLibraryRegistry();
  const guiWidget = qualified('gui', 'Widget');
  const guiCanvas = qualified('gui', 'Canvas');
  const guiLabel = qualified('gui', 'Label');
  const guiButton = qualified('gui', 'Button');
  const guiWindow = qualified('gui', 'Window');
  const guiFrame = qualified('gui', 'Frame');
  const guiLineEdit = qualified('gui', 'LineEdit');
  const guiTextEdit = qualified('gui', 'TextEdit');
  const guiProgressBar = qualified('gui', 'ProgressBar');
  const guiSpinBox = qualified('gui', 'SpinBox');
  const guiFloatSpinBox = qualified('gui', 'FloatSpinBox');
  const guiSlider = qualified('gui', 'Slider');
  const guiCheckBox = qualified('gui', 'CheckBox');
  const guiRadioButton = qualified('gui', 'RadioButton');
  const guiComboBox = qualified('gui', 'ComboBox');
  const guiTable = qualified('gui', 'Table');
  const guiModal = qualified('gui', 'Modal');
  const guiTimer = qualified('gui', 'Timer');
  const guiKeyboardEvent = qualified('gui', 'KeyboardEvent');
  const guiMouseEvent = qualified('gui', 'MouseEvent');
  const guiMouseScrollEvent = qualified('gui', 'MouseScrollEvent');
  const guiImageBox = qualified('gui', 'ImageBox');
  const guiIcon = qualified('gui', 'Icon');
  const guiTabWidget = qualified('gui', 'TabWidget');
  const guiBarChart = qualified('gui', 'BarChart');
  const guiLineChart = qualified('gui', 'LineChart');
  const guiPieChart = qualified('gui', 'PieChart');
  const guiChildParameter: ParameterSpec = {
    name: 'child',
    type: guiWidget,
    acceptedTypes: [guiWidget],
    acceptedDescription: 'gui widget',
  };
  const drawableMoveMethod = functionSpec('move', [
    { name: 'dx', type: FLOAT },
    { name: 'dy', type: FLOAT },
  ], VOID);
  const drawableTransformProperties = [
    propertySpec('origin_x', FLOAT, true, 'Локальная координата X точки отсчёта. Изменяется методом set_origin().'),
    propertySpec('origin_y', FLOAT, true, 'Локальная координата Y точки отсчёта. Изменяется методом set_origin().'),
    propertySpec('rotation', FLOAT, false, 'Угол поворота в градусах по часовой стрелке.'),
  ];
  const drawableTransformMethods = [
    functionSpec('set_origin', [
      { name: 'x', type: FLOAT },
      { name: 'y', type: FLOAT },
    ], VOID, {
      documentation: 'Назначает локальную точку отсчёта; мировая позиция этой точки задаётся свойствами x и y.',
    }),
    functionSpec('rotate', [{ name: 'angle', type: FLOAT }], VOID, {
      documentation: 'Прибавляет угол в градусах к текущему rotation. Положительный угол вращает по часовой стрелке.',
    }),
  ];

  const positioned = [
    propertySpec('x', INT),
    propertySpec('y', INT),
    propertySpec('width', INT),
    propertySpec('height', INT),
  ];
  // Базовое состояние виджета: видимость и доступность.
  const widgetState = [
    propertySpec('visible', BOOL, false,
      'Видимость виджета. visible = false — виджет не рисуется и не принимает событий, но остаётся в памяти со всеми свойствами.'),
    propertySpec('enabled', BOOL, false,
      'Доступность виджета. enabled = false — виджет остаётся на экране, но выключен: рисуется приглушённо-серым, не реагирует на мышь и клавиатуру, его события не срабатывают. У контейнера (Frame, TabWidget) выключает и всё содержимое.'),
    propertySpec('hint', STRING, false,
      'Всплывающая подсказка: строка, которая появляется рядом с курсором, если задержать его над виджетом. Пустая строка (по умолчанию) — подсказки нет. Не путать с placeholder: тот живёт внутри пустого поля ввода, hint всплывает над любым виджетом.'),
  ];
  const styleable = [
    propertySpec('style', STRING, false,
      'IdySS-строка стилей вида "color: red; border-radius: 8px;". Наклейка поверх обычных свойств; опечатки и неизвестные свойства молча игнорируются, пустая строка снимает наклейку.'),
    propertySpec('style_hover', STRING, false,
      'IdySS-стили, действующие пока курсор наведён на виджет. Тот же словарь и то же молчание об опечатках, что у style.'),
    propertySpec('style_active', STRING, false,
      'IdySS-стили, действующие пока виджет зажат мышью. Тот же словарь и то же молчание об опечатках, что у style.'),
    propertySpec('style_disabled', STRING, false,
      'IdySS-стили, действующие пока виджет выключен (enabled = false). Тот же словарь и то же молчание об опечатках, что у style; когда виджет снова включают, наклейка снимается сама.'),
  ];
  // Форма как у on_click: без параметров или с sender СВОЕГО виджета.
  // Раньше on_change был свободным ANY-свойством и молча принимал колбэк
  // любой сигнатуры (и вообще любое значение) — находка методистов
  // 2026-09-03: «сигнатура проверяется у on_click, но не у on_change».
  const changeableFor = (widget: QualifiedType) => [
    callbackPropertySpec('on_change', [
      callbackSpec([]),
      callbackSpec([widget]),
    ]),
  ];
  // События виджетов (спека some_widget_events/01, вердикты владельца 2026-09-26). Формы одни на
  // всех: без параметров, с отправителем, у событий с данными — ещё (sender, evt). Учебник
  // рассказывает про два-три события на виджет, справочник — про все.
  const pointerEventsFor = (widget: QualifiedType) => [
    callbackPropertySpec('on_mouse_enter', [callbackSpec([]), callbackSpec([widget])],
      'Курсор вошёл в виджет. Внешность при наведении задаёт style_hover без кода; событие нужно, когда наведение должно что-то сделать — показать подсказку, подсветить соседа. Выключенный или скрытый виджет событий не получает.'),
    callbackPropertySpec('on_mouse_leave', [callbackSpec([]), callbackSpec([widget])],
      'Курсор вышел из виджета. Парное к on_mouse_enter.'),
    callbackPropertySpec('on_mouse_pressed', [callbackSpec([]), callbackSpec([widget]), callbackSpec([widget, guiMouseEvent])],
      'Кнопку мыши нажали над виджетом. В evt: x и y от левого верхнего угла виджета, mouse_button ("LEFT", "RIGHT", "MIDDLE"), ctrl, shift, alt. Правая кнопка — тоже здесь: сравнивайте evt.mouse_button с "RIGHT" (браузерное меню над виджетом с этим обработчиком не появляется). Порядок жеста: on_mouse_pressed → on_mouse_released → on_click. Щелчки по виджетам внутри контейнера самому контейнеру не достаются.'),
    callbackPropertySpec('on_mouse_released', [callbackSpec([]), callbackSpec([widget]), callbackSpec([widget, guiMouseEvent])],
      'Кнопку мыши отпустили над виджетом. Данные — как у on_mouse_pressed. Вместе с ним — «удержание»: нажали — начали, отпустили — закончили.'),
    callbackPropertySpec('on_mouse_move', [callbackSpec([]), callbackSpec([widget]), callbackSpec([widget, guiMouseEvent])],
      'Мышь движется над виджетом; приходит только когда обработчик назначен, десятки раз в секунду — тяжёлую работу в нём не делайте. Данные — как у on_mouse_pressed.'),
  ];
  const focusEventsFor = (widget: QualifiedType) => [
    callbackPropertySpec('on_focus_in', [callbackSpec([]), callbackSpec([widget])],
      'Виджет получил фокус ввода — щелчком или клавишей Tab. У окна: окно вывели наверх щелчком.'),
    callbackPropertySpec('on_focus_out', [callbackSpec([]), callbackSpec([widget])],
      'Виджет потерял фокус. У поля ввода перед этим уже сработал on_editing_finished, если текст меняли.'),
  ];
  const keyEventsFor = (widget: QualifiedType) => [
    callbackPropertySpec('on_key_pressed', [callbackSpec([]), callbackSpec([widget]), callbackSpec([widget, guiKeyboardEvent])],
      'Клавишу нажали, когда фокус на этом виджете; у окна — когда фокус не в текстовом поле (ввод в LineEdit, TextEdit, счётчики и список окну не отдаётся). evt.key — как у холста: "W", "7", "ArrowLeft", "Enter", "Escape"; evt.ctrl, evt.shift, evt.alt — зажатые модификаторы. Событие всплывает: после кнопки, флажка, ползунка, таблицы или холста его получает их окно.'),
    callbackPropertySpec('on_key_released', [callbackSpec([]), callbackSpec([widget]), callbackSpec([widget, guiKeyboardEvent])],
      'Клавишу отпустили. Данные и всплытие — как у on_key_pressed.'),
  ];
  const clickableFor = (widget: QualifiedType) => [
    callbackPropertySpec('on_click', [callbackSpec([]), callbackSpec([widget])],
      'Щелчок по виджету — по его собственной поверхности: щелчки по виджетам внутри контейнера ему не достаются.'),
  ];
  const doubleClickableFor = (widget: QualifiedType) => [
    callbackPropertySpec('on_double_click', [callbackSpec([]), callbackSpec([widget]), callbackSpec([widget, guiMouseEvent])],
      'Двойной щелчок. Перед ним уже пришли два одиночных (у таблицы — on_select, строка в selected_row). Данные — как у on_mouse_pressed.'),
  ];
  const inheritableColorRoles = [
    propertySpec('text_color', COLOR),
    propertySpec('background_color', COLOR),
  ];
  const colorRoles = [
    ...inheritableColorRoles,
    propertySpec('border_color', COLOR),
  ];
  const fontSized = [
    propertySpec('font_size', INT),
  ];
  const buttonClickable = [
    callbackPropertySpec('on_click', [
      callbackSpec([]),
      callbackSpec([guiButton]),
    ]),
  ];
  const drawableDrawable = qualified('drawable', 'Drawable');
  const timeStamp = qualified('time', 'stamp');
  const fileIStream = qualified('file', 'istream');
  const fileOStream = qualified('file', 'ostream');
  const jsonValue = qualified('json', 'Value');
  const xmlNode = qualified('xml', 'Node');
  const csvTable = qualified('csv', 'Table');
  const jsonObject = qualified('json', 'Object');
  const jsonArray = qualified('json', 'Array');
  const sqliteDatabase = qualified('sqlite', 'Database');
  const sqliteStatement = qualified('sqlite', 'Statement');
  const sqliteResult = qualified('sqlite', 'Result');
  const sqliteValue = qualified('sqlite', 'Value');
  const typesInt64 = qualified('types', 'int64');
  const typesUint64 = qualified('types', 'uint64');
  const audioMusic = qualified('audio', 'Music');
  const imageImage = qualified('image', 'Image');
  const imageStatic = qualified('image', 'Static');
  const fontsFont = qualified('fonts', 'Font');

  registry.registerModule(moduleSpec('system', [
    functionSpec('set_recursion_depth', [{ name: 'depth', type: INT }], VOID, {
      documentation: 'Задаёт предел глубины вложенных вызовов (по умолчанию 20000, допустимо от 10 до 200000).',
    }),
    functionSpec('set_warnings', [{ name: 'enabled', type: BOOL }], VOID, {
      documentation: 'Включает (true) или выключает (false) предупреждения времени выполнения (runtime warning) для этой программы: о непоказанном окне, о забытом виджете, о незакрытом файле. По умолчанию включены. Предупреждения компиляции выключить нельзя — они печатаются до запуска. Пользуйтесь осознанно: предупреждение — это подсказка о тихой поломке, а не помеха.',
    }),
    functionSpec('recursion_depth', [], INT, {
      documentation: 'Текущий предел глубины вложенных вызовов.',
    }),
    functionSpec('exit', [{ name: 'code', type: INT, defaultValue: '0' }], VOID, {
      documentation: 'Немедленно завершает программу с указанным кодом.',
    }),
    functionSpec('platform', [], STRING, {
      documentation: 'Где выполняется программа: "cli", "web" или "vscode".',
    }),
    functionSpec('version', [], STRING, {
      documentation: 'Версия Idyllium, например "1.5.0".',
    }),
  ]));

  registry.registerModule(moduleSpec('console', [
    functionSpec('write', [], VOID, {
      variadic: true,
      variadicTypes: [ANY_TYPE],
      printsValues: true,
      codegen: { target: 'console.write', shape: 'args' },
      documentation: 'Выводит значения подряд без автоматических пробелов и переноса строки. Правила о том, что печатается, — те же, что у writeln().',
    }),
    functionSpec('writeln', [], VOID, {
      variadic: true,
      variadicTypes: [ANY_TYPE],
      printsValues: true,
      codegen: { target: 'console.writeln', shape: 'args' },
      documentation: 'Выводит значения подряд, затем переносит строку. Печатать можно значения, объекты своих классов с контрактом to_string (в том числе внутри массивов любой вложенности) и те библиотечные типы, у которых есть текстовый вид; библиотечный объект без текстового вида компилятор печатать не даст.',
    }),
    functionSpec('clear', [], VOID, {
      documentation: 'Очищает содержимое консоли.',
      codegen: { target: 'console.clear', shape: 'args' },
    }),
    functionSpec('get_int', [], INT, { codegen: { target: 'console.get_int', shape: 'context-only' } }),
    functionSpec('get_float', [], FLOAT, { codegen: { target: 'console.get_float', shape: 'context-only' } }),
    functionSpec('get_string', [], STRING, { codegen: { target: 'console.get_string', shape: 'args' } }),
    functionSpec('set_precision', [{ name: 'digits', type: INT }], VOID, { codegen: { target: 'console.set_precision', shape: 'context-first' } }),
  ]));

  registry.registerModule(moduleSpec('math', [
    functionSpec('abs', [{ name: 'value', type: FLOAT, acceptedTypes: [FLOAT, MATH_COMPLEX], acceptedDescription: 'number or math.Complex' }], FLOAT, {
      returnTypeRule: 'match-integer-argument',
      documentation: 'Модуль числа. Тип результата повторяет аргумент: abs(int) даёт int, abs(float) — float; abs(math.Complex) — float, модуль |z|.',
    }),
    functionSpec('sqrt', [{ name: 'value', type: FLOAT, acceptedTypes: [FLOAT, MATH_COMPLEX], acceptedDescription: 'number or math.Complex' }], FLOAT, {
      returnTypeRule: 'complex-when-complex-argument',
      documentation: 'Квадратный корень. Отрицательное вещественное — ошибка выполнения; комплексный аргумент даёт главное значение корня (то же, что z.sqrt()).',
    }),
    functionSpec('round', [
      { name: 'value', type: FLOAT },
      { name: 'digits', type: INT },
    ], FLOAT, {
      minArguments: 1,
      returnTypeRule: 'int-without-digits',
      documentation: 'Округляет к ближайшему. Без digits возвращает int; с digits — float с указанным числом знаков после точки.',
    }),
    functionSpec('floor', [
      { name: 'value', type: FLOAT },
      { name: 'digits', type: INT },
    ], FLOAT, {
      minArguments: 1,
      returnTypeRule: 'int-without-digits',
      documentation: 'Округляет вниз. Без digits возвращает int; с digits — float, отрезанный до указанного числа знаков.',
    }),
    functionSpec('ceil', [
      { name: 'value', type: FLOAT },
      { name: 'digits', type: INT },
    ], FLOAT, {
      minArguments: 1,
      returnTypeRule: 'int-without-digits',
      documentation: 'Округляет вверх. Без digits возвращает int; с digits — float с указанным числом знаков.',
    }),
    functionSpec('pow', [
      { name: 'value', type: FLOAT, acceptedTypes: [FLOAT, MATH_COMPLEX], acceptedDescription: 'number or math.Complex' },
      { name: 'power', type: FLOAT, acceptedTypes: [FLOAT, MATH_COMPLEX], acceptedDescription: 'number or math.Complex' },
    ], FLOAT, {
      returnTypeRule: 'complex-when-complex-argument',
      documentation: 'Степень. Если основание или показатель — math.Complex, результат комплексный (как z.pow(w)).',
    }),
    functionSpec('clamp', [
      { name: 'min', type: FLOAT },
      { name: 'value', type: FLOAT },
      { name: 'max', type: FLOAT },
    ], FLOAT, {
      returnTypeRule: 'int-when-all-integer-numeric',
    }),
    functionSpec('sin', [{ name: 'radians', type: FLOAT, acceptedTypes: [FLOAT, MATH_COMPLEX], acceptedDescription: 'number or math.Complex' }], FLOAT, {
      returnTypeRule: 'complex-when-complex-argument',
      documentation: 'Синус угла в радианах; комплексный аргумент даёт комплексный синус (как z.sin()).',
    }),
    functionSpec('cos', [{ name: 'radians', type: FLOAT, acceptedTypes: [FLOAT, MATH_COMPLEX], acceptedDescription: 'number or math.Complex' }], FLOAT, {
      returnTypeRule: 'complex-when-complex-argument',
      documentation: 'Косинус угла в радианах; комплексный аргумент даёт комплексный косинус (как z.cos()).',
    }),
    functionSpec('tan', [{ name: 'radians', type: FLOAT, acceptedTypes: [FLOAT, MATH_COMPLEX], acceptedDescription: 'number or math.Complex' }], FLOAT, {
      returnTypeRule: 'complex-when-complex-argument',
      documentation: 'Тангенс угла в радианах; комплексный аргумент даёт комплексный тангенс (как z.tan()).',
    }),
    functionSpec('asin', [{ name: 'value', type: FLOAT }], FLOAT),
    functionSpec('acos', [{ name: 'value', type: FLOAT }], FLOAT),
    functionSpec('atan', [{ name: 'value', type: FLOAT }], FLOAT),
    functionSpec('atan2', [
      { name: 'y', type: FLOAT },
      { name: 'x', type: FLOAT },
    ], FLOAT, {
      documentation: 'Угол (в радианах) от начала координат до точки (x, y) — сначала y! Работает во всех четырёх квадрантах и не боится x = 0. Рецепт для Canvas: повернуться к цели — rotation = math.to_degrees(math.atan2(target_y - y, target_x - x)); ось Y экрана смотрит вниз, поэтому угол идёт по часовой — как rotation у drawable, поправки не нужны.',
    }),
    functionSpec('log', [{ name: 'value', type: FLOAT, acceptedTypes: [FLOAT, MATH_COMPLEX], acceptedDescription: 'number or math.Complex' }], FLOAT, {
      returnTypeRule: 'complex-when-complex-argument',
      documentation: 'Натуральный логарифм. Неположительное вещественное — ошибка выполнения; комплексный аргумент даёт главное значение логарифма (то же, что z.ln()).',
    }),
    functionSpec('log10', [{ name: 'value', type: FLOAT }], FLOAT),
    functionSpec('to_radians', [{ name: 'degrees', type: FLOAT }], FLOAT),
    functionSpec('to_degrees', [{ name: 'radians', type: FLOAT }], FLOAT),
    functionSpec('gcd', [{ name: 'a', type: INT }, { name: 'b', type: INT }], INT, {
      documentation: 'Наибольший общий делитель двух целых. Знак не важен: gcd(-12, 18) — 6; gcd(0, 0) — 0. Точен при любом размере чисел.',
    }),
    functionSpec('lcm', [{ name: 'a', type: INT }, { name: 'b', type: INT }], INT, {
      documentation: 'Наименьшее общее кратное двух целых; если одно из них 0 — 0. Точен при любом размере чисел.',
    }),
    functionSpec('factorial', [{ name: 'n', type: INT }], INT, {
      documentation: 'n! — произведение чисел от 1 до n; factorial(0) — 1. Считается точно: 100! печатает все 158 цифр. n — от 0 до 10000.',
    }),
    functionSpec('is_prime', [{ name: 'n', type: INT }], BOOL, {
      documentation: 'Простое ли число: true для 2, 3, 5, 7…; false для 0, 1, отрицательных и составных. Проверка точная (без вероятностных «почти простых») для чисел до 3317044064679887385961980.',
    }),
    functionSpec('divisors', [{ name: 'n', type: INT }], arrayType(INT, null, true), {
      documentation: 'Все делители положительного числа по возрастанию: divisors(12) — [1, 2, 3, 4, 6, 12]. n — от 1 до 9007199254740991.',
    }),
    functionSpec('sign', [{ name: 'value', type: FLOAT }], FLOAT, {
      returnTypeRule: 'match-integer-argument',
      documentation: 'Знак числа: -1, 0 или 1. Тип результата повторяет аргумент: sign(int) даёт int, sign(float) — float.',
    }),
    functionSpec('hypot', [{ name: 'a', type: FLOAT }, { name: 'b', type: FLOAT }], FLOAT, {
      documentation: 'Длина гипотенузы по двум катетам — sqrt(a² + b²): расстояние между точками на холсте без ручного возведения в квадрат.',
    }),
    functionSpec('Complex', [
      { name: 're', type: FLOAT, defaultValue: '0' },
      { name: 'im', type: FLOAT, defaultValue: '0' },
    ], MATH_COMPLEX, {
      minArguments: 0,
      documentation: 'Комплексное число re + im·i. Без аргументов — ноль; math.Complex(3) — вещественное 3. Вещественные числа входят в арифметику с комплексными сами: 2 * z и z + 1 работают без приведения.',
    }),
    functionSpec('polar', [
      { name: 'modulus', type: FLOAT },
      { name: 'argument', type: FLOAT },
    ], MATH_COMPLEX, {
      documentation: 'Комплексное число по модулю и аргументу (в радианах): modulus · (cos argument + i · sin argument). Отрицательный модуль — ошибка выполнения.',
    }),
  ], [
    { name: 'pi', type: FLOAT, documentation: 'Число π.' },
    { name: 'e', type: FLOAT, documentation: 'Число Эйлера.' },
    { name: 'I', type: MATH_COMPLEX, documentation: 'Мнимая единица i: math.I * math.I == -1.' },
  ], [
    typeSpec('Complex', [
      propertySpec('re', FLOAT, true, 'Вещественная часть.'),
      propertySpec('im', FLOAT, true, 'Мнимая часть.'),
    ], [
      functionSpec('abs', [], FLOAT, { documentation: 'Модуль |z| — расстояние до нуля на комплексной плоскости.' }),
      functionSpec('arg', [], FLOAT, { documentation: 'Главное значение аргумента в радианах, из промежутка (−π; π]; у нуля — 0.' }),
      functionSpec('conjugate', [], MATH_COMPLEX, { documentation: 'Сопряжённое число re − im·i.' }),
      functionSpec('plus', [{ name: 'other', type: MATH_COMPLEX }], MATH_COMPLEX, { documentation: 'Контракт знака +: z + w.' }),
      functionSpec('minus', [{ name: 'other', type: MATH_COMPLEX }], MATH_COMPLEX, { documentation: 'Контракт знака −: z − w.' }),
      functionSpec('multiply', [{ name: 'other', type: MATH_COMPLEX }], MATH_COMPLEX, { documentation: 'Контракт знака *: z · w.' }),
      functionSpec('divide', [{ name: 'other', type: MATH_COMPLEX }], MATH_COMPLEX, { documentation: 'Контракт знака /: z / w. Деление на ноль — ошибка выполнения.' }),
      functionSpec('opposite', [], MATH_COMPLEX, { documentation: 'Контракт унарного минуса: −z.' }),
      functionSpec('pow', [{ name: 'exponent', type: MATH_COMPLEX }], MATH_COMPLEX, {
        documentation: 'Степень. Целый показатель считается точным умножением (формула Муавра без погрешности cos/sin): math.I.pow(2) — ровно −1. Дробный и комплексный показатель — главное значение exp(w · ln z).',
      }),
      functionSpec('sqrt', [], MATH_COMPLEX, { documentation: 'Главное значение квадратного корня (вещественная часть неотрицательна): math.Complex(-4).sqrt() — 2i. Оба корня даёт roots(2).' }),
      functionSpec('roots', [{ name: 'degree', type: INT }], arrayType(MATH_COMPLEX, null, true), {
        documentation: 'Все корни степени degree — degree чисел на окружности, от главного против часовой стрелки: math.Complex(1).roots(3) — три кубических корня из единицы.',
      }),
      functionSpec('exp', [], MATH_COMPLEX, { documentation: 'Экспонента e^z.' }),
      functionSpec('ln', [], MATH_COMPLEX, { documentation: 'Главное значение натурального логарифма: ln|z| + i·arg z. У нуля логарифма нет — ошибка выполнения.' }),
      functionSpec('sin', [], MATH_COMPLEX),
      functionSpec('cos', [], MATH_COMPLEX),
      functionSpec('tan', [], MATH_COMPLEX, { documentation: 'Тангенс; там, где косинус равен нулю, — ошибка выполнения.' }),
      functionSpec('sinh', [], MATH_COMPLEX),
      functionSpec('cosh', [], MATH_COMPLEX),
      functionSpec('is_close', [
        { name: 'other', type: MATH_COMPLEX },
        { name: 'epsilon', type: FLOAT, defaultValue: '0.000000001' },
      ], BOOL, {
        minArguments: 1,
        documentation: 'Близки ли числа: |z − other| <= epsilon. Вычисленные значения сравнивайте так, а не знаком ==: у комплексных, как у float, точное равенство почти никогда не выполняется.',
      }),
      functionSpec('to_string', [], STRING, { documentation: 'Алгебраическая форма: «3 + 4i», «-2.5i», «i», «0». При печати части округляются как обычные числа (console.set_precision).' }),
      functionSpec('to_polar_string', [], STRING, { documentation: 'Тригонометрическая форма: «5(cos 0.92729522 + i sin 0.92729522)».' }),
    ]),
  ]));

  registry.registerModule(moduleSpec('random', [
    functionSpec('create_int', [{ name: 'min', type: INT }, { name: 'max', type: INT }], INT, {
      documentation: 'Случайное целое число от min до max; обе границы включены.',
    }),
    functionSpec('create_float', [{ name: 'min', type: FLOAT }, { name: 'max', type: FLOAT }], FLOAT, {
      documentation: 'Случайное дробное число от min до max; обе границы включены (как в Python).',
    }),
    functionSpec('mulberry32', [], INT, {
      documentation: 'Классический генератор mulberry32: целое от 0 до 4294967295. Подчиняется random.set_seed().',
    }),
    functionSpec('choose_from', [{
      name: 'collection',
      type: ANY_TYPE,
      acceptedTypes: [STRING, arrayType(ANY_TYPE, null, true)],
      acceptedDescription: 'string or array',
    }], ANY_TYPE, {
      documentation: 'Выбирает случайный символ строки или случайный элемент массива.',
      returnTypeRule: 'element-of-collection',
    }),
    functionSpec('shuffle', [{
      name: 'collection',
      type: ANY_TYPE,
      acceptedTypes: [STRING, arrayType(ANY_TYPE, null, true)],
      acceptedDescription: 'string or array',
    }], ANY_TYPE, {
      documentation: 'Возвращает перемешанную копию строки или массива; оригинал не меняется. Подчиняется random.set_seed().',
      returnTypeRule: 'same-as-argument',
      resultMustBeUsed: true,
    }),
    functionSpec('set_seed', [{ name: 'seed', type: INT }], VOID),
  ]));

  registry.registerModule(moduleSpec('time', [
    functionSpec('sleep', [{ name: 'seconds', type: FLOAT }], VOID),
    functionSpec('now', [
      { name: 'timezone', type: STRING, defaultValue: '"UTC"' },
    ], timeStamp, {
      minArguments: 0,
      documentation: 'Возвращает текущий момент в указанном IANA-часовом поясе; по умолчанию используется UTC.',
    }),
    functionSpec('from_unix', [
      { name: 'seconds', type: FLOAT },
      { name: 'timezone', type: STRING, defaultValue: '"UTC"' },
    ], timeStamp, {
      minArguments: 1,
      documentation: 'Создаёт метку из Unix-времени (секунды, можно с дробной частью — она станет миллисекундами) и отображает её в указанном IANA-часовом поясе.',
    }),
    functionSpec('create', [
      { name: 'year', type: INT },
      { name: 'month', type: INT },
      { name: 'day', type: INT },
      { name: 'hour', type: INT, defaultValue: '0' },
      { name: 'minute', type: INT, defaultValue: '0' },
      { name: 'second', type: INT, defaultValue: '0' },
      { name: 'millisecond', type: INT, defaultValue: '0' },
      { name: 'timezone', type: STRING, defaultValue: '"UTC"' },
    ], timeStamp, {
      minArguments: 3,
      documentation: 'Создаёт метку с заданной датой и временем: time.create(2026, 9, 24, 18, 3). Компоненты трактуются в указанном IANA-часовом поясе (по умолчанию UTC); несуществующая дата — ошибка.',
    }),
  ], [], [
    typeSpec('stamp', [
      propertySpec('year', INT, true, 'Год в часовом поясе метки.'),
      propertySpec('month', INT, true, 'Номер месяца от 1 до 12 в часовом поясе метки.'),
      propertySpec('day', INT, true, 'День месяца в часовом поясе метки.'),
      propertySpec('hour', INT, true, 'Час от 0 до 23 в часовом поясе метки.'),
      propertySpec('minute', INT, true, 'Минута от 0 до 59.'),
      propertySpec('second', INT, true, 'Секунда от 0 до 59.'),
      propertySpec('millisecond', INT, true, 'Миллисекунда от 0 до 999.'),
      propertySpec('week_day', INT, true, 'День недели от 0 (воскресенье) до 6 (суббота).'),
      propertySpec('unix', INT, true, 'Unix-время в целых секундах; не меняется при смене часового пояса.'),
      propertySpec('timezone', STRING, true, 'Каноническое IANA-имя часового пояса.'),
    ], [
      functionSpec('in_timezone', [{ name: 'timezone', type: STRING }], timeStamp, {
        documentation: 'Возвращает новую метку того же момента в другом IANA-часовом поясе.',
      }),
      functionSpec('to_string', [], STRING),
    ]),
  ]));

  registry.registerModule(moduleSpec('file', [
    functionSpec('exists', [{ name: 'path', type: STRING }], BOOL, {
      documentation: 'Проверяет существование файла или каталога.',
    }),
    functionSpec('is_file', [{ name: 'path', type: STRING }], BOOL, {
      documentation: 'Проверяет, существует ли путь и является ли он файлом.',
    }),
    functionSpec('is_directory', [{ name: 'path', type: STRING }], BOOL, {
      documentation: 'Проверяет, существует ли путь и является ли он каталогом.',
    }),
    functionSpec('create_directory', [
      { name: 'path', type: STRING },
      { name: 'parents', type: BOOL, defaultValue: 'false' },
    ], VOID, {
      minArguments: 1,
      documentation: 'Создаёт каталог; parents=true также создаёт недостающие родительские каталоги.',
    }),
    functionSpec('list_directory', [{ name: 'path', type: STRING }], arrayType(STRING, null, true), {
      documentation: 'Возвращает отсортированные имена непосредственных потомков каталога.',
    }),
    functionSpec('copy', [
      { name: 'source', type: STRING },
      { name: 'destination', type: STRING },
    ], VOID, {
      documentation: 'Копирует файл или дерево каталогов, не перезаписывая существующую цель.',
    }),
    functionSpec('rename', [
      { name: 'source', type: STRING },
      { name: 'destination', type: STRING },
    ], VOID, {
      documentation: 'Переименовывает или перемещает файл либо каталог внутри проекта.',
    }),
    functionSpec('remove', [
      { name: 'path', type: STRING },
      { name: 'recursive', type: BOOL, defaultValue: 'false' },
    ], VOID, {
      minArguments: 1,
      documentation: 'Удаляет файл или пустой каталог; recursive=true разрешает удалить дерево каталогов.',
    }),
    functionSpec('open', [
      { name: 'path', type: STRING },
      { name: 'mode', type: STRING },
      { name: 'encoding', type: STRING, defaultValue: '"utf-8"' },
    ], ANY_TYPE, {
      minArguments: 2,
      documentation: 'Открывает файл. Режимы: "read" — чтение (file.istream); "write" — запись с чистого листа, прежнее содержимое стирается (file.ostream); "append" — дозапись в конец, существующее содержимое сохраняется, отсутствующий файл создаётся пустым (file.ostream). Третий аргумент — кодировка файла (любая из encoding.list_encodings()); без него — UTF-8. Чтение строгое: файл в другой кодировке — ошибка с подсказкой, на что он похож, а не ромбики; при записи непредставимый символ — ошибка.',
    }),
  ], [], [
    typeSpec('istream', [
      propertySpec('is_open', BOOL, true, 'Показывает, открыт ли поток.'),
    ], [
      functionSpec('read', [{ name: 'count', type: INT }], STRING, {
        minArguments: 0,
        documentation: 'Читает count символов либо весь оставшийся текст, если count не указан.',
      }),
      functionSpec('read_line', [], STRING, {
        documentation: 'Читает строку целиком, включая завершающий перевод строки, если он есть в файле (симметрично write_line, который его добавляет; у последней строки без перевода — без него). Для чистого текста используйте .trim().',
      }),
      functionSpec('read_all', [], STRING),
      functionSpec('has_next_line', [], BOOL),
      functionSpec('close', [], VOID),
    ]),
    typeSpec('ostream', [
      propertySpec('is_open', BOOL, true, 'Показывает, открыт ли поток.'),
    ], [
      functionSpec('write', [], VOID, {
        variadic: true,
        variadicTypes: [ANY_TYPE],
        printsValues: true,
        documentation: 'Записывает значения без автоматического перевода строки.',
      }),
      functionSpec('write_line', [], VOID, {
        variadic: true,
        variadicTypes: [ANY_TYPE],
        printsValues: true,
        documentation: 'Записывает значения и добавляет перевод строки.',
      }),
      functionSpec('close', [], VOID),
    ]),
  ]));

  const hashDataParameter = {
    name: 'data',
    type: ANY_TYPE,
    acceptedTypes: [STRING, arrayType(INT, null, true)],
    acceptedDescription: 'string or byte array',
  } as const;

  registry.registerModule(moduleSpec('hash', [
    functionSpec('crc32', [hashDataParameter], INT, {
      documentation: 'Контрольная сумма CRC-32 (как в ZIP и PNG): целое от 0 до 4294967295. Строка хешируется как её UTF-8-байты.',
    }),
    functionSpec('fnv1a', [hashDataParameter], INT, {
      documentation: 'Хеш FNV-1a (32 бита): целое от 0 до 4294967295. Простой и быстрый, легко повторить вручную.',
    }),
    functionSpec('adler32', [hashDataParameter], INT, {
      documentation: 'Контрольная сумма Adler-32 (из zlib): целое от 0 до 4294967295.',
    }),
    functionSpec('sha256', [hashDataParameter], STRING, {
      documentation: 'Криптографический хеш SHA-256: строка из 64 шестнадцатеричных цифр в нижнем регистре (как sha256sum и git).',
    }),
    functionSpec('sha256_bytes', [hashDataParameter], arrayType(INT, null, true), {
      documentation: 'Тот же SHA-256, но в виде массива из 32 байтов.',
    }),
  ]));

  const qrLevelParameter = { name: 'level', type: STRING, defaultValue: '"M"' };
  const qrPictureParameter = {
    name: 'picture',
    type: ANY_TYPE,
    acceptedTypes: [imageStatic, qualified('image', 'Bitmap')],
    acceptedDescription: 'image.Static or image.Bitmap',
  };
  registry.registerModule(moduleSpec('qr', [
    functionSpec('encode', [{ name: 'text', type: STRING }, qrLevelParameter], arrayType(arrayType(BOOL, null, true), null, true), {
      minArguments: 1,
      documentation: 'QR-код текста как квадратная таблица клеток: grid[строка][столбец] == true — клетка тёмная. Сторона таблицы — grid.length (от 21 и больше: чем длиннее текст, тем крупнее код). Полей вокруг кода в таблице нет — светлую рамку шириной хотя бы в 4 клетки рисует тот, кто выводит код, иначе сканер его не найдёт. level — запас прочности: "L" (low), "M" (medium, по умолчанию), "Q" (quartile), "H" (high) — чем выше, тем больше клеток можно испортить без потери текста и тем крупнее код. Текст кодируется в UTF-8, русские буквы и эмодзи читаются телефоном верно.',
    }),
    functionSpec('to_static', [{ name: 'text', type: STRING }, { name: 'scale', type: INT, defaultValue: '8' }, qrLevelParameter], imageStatic, {
      minArguments: 1,
      documentation: 'Готовая картинка QR-кода: чёрные клетки на белом, с положенными полями в 4 клетки. scale — сторона клетки в пикселях (от 1 до 64, по умолчанию 8). Результат — обычный image.Static: его можно показать в gui.ImageBox, нарисовать спрайтом, сохранить через export_to_file("code.png"), перекрасить через tint().',
    }),
    functionSpec('fits', [{ name: 'text', type: STRING }, qrLevelParameter], BOOL, {
      minArguments: 1,
      documentation: 'Поместится ли текст в QR-код на этом уровне — проверка до отказа encode() и to_static().',
    }),
    functionSpec('capacity', [qrLevelParameter], INT, {
      minArguments: 0,
      documentation: 'Сколько БАЙТ текста вмещает самый большой QR-код на уровне: "L" — 2953, "M" — 2331, "Q" — 1663, "H" — 1273. Латинская буква и цифра — один байт, русская буква — два, эмодзи — четыре.',
    }),
    functionSpec('decode', [qrPictureParameter], STRING, {
      documentation: 'Читает QR-код с картинки (image.Static или image.Bitmap) и возвращает его текст. Годятся файлы картинок и снимки экрана, в том числе светлый код на тёмном фоне; фотография с рук под углом читается не всегда. Кода на картинке нет — ошибка выполнения; проверить заранее можно через has_code().',
    }),
    functionSpec('has_code', [qrPictureParameter], BOOL, {
      documentation: 'Есть ли на картинке QR-код, который удаётся прочитать.',
    }),
  ]));

  const httpResponse = qualified('http', 'Response');
  registry.registerModule(moduleSpec('http', [
    functionSpec('get', [{ name: 'address', type: STRING }], httpResponse, {
      documentation: 'Отправляет GET-запрос и возвращает http.Response — переменную этого типа обычно и объявляют сразу с вызовом; объявленная без него заготовка пуста честно: статус 0, текст пустой. Только http/https, и только GET и POST: PUT и DELETE библиотека не делает. Свои заголовки к запросу не приложить — ключ в заголовке требующие API остаются за пределами курса. Таймаут — 10 секунд (меняется http.set_timeout). В Web IDE работает для сайтов, разрешающих браузерные запросы (CORS); иначе — читаемая ошибка с подсказкой про консольный запуск.',
    }),
    functionSpec('post', [
      { name: 'address', type: STRING },
      { name: 'body', type: STRING },
    ], httpResponse, {
      documentation: 'Отправляет POST-запрос с текстовым телом и возвращает http.Response. Тип содержимого всегда text/plain; charset=utf-8 — выбрать application/json или приложить свои заголовки нельзя.',
    }),
    functionSpec('set_timeout', [{ name: 'seconds', type: INT }], VOID, {
      documentation: 'Таймаут сетевых запросов в секундах (1–300, по умолчанию 10). Действует на все последующие get/post.',
    }),
  ], [], [
    typeSpec('Response', [
      propertySpec('status', INT, true, 'HTTP-статус ответа: 200, 404, 500…'),
      propertySpec('ok', BOOL, true, 'true, если статус в диапазоне 200–299.'),
      propertySpec('text', STRING, true, 'Тело ответа как текст. Для JSON — дальше json.parse(r.text).'),
    ], [
      functionSpec('header', [{ name: 'name', type: STRING }], STRING, {
        documentation: 'Значение заголовка ответа по имени (регистр не важен); пустая строка, если заголовка нет.',
      }),
    ]),
  ]));

  const webRequest = qualified('web', 'Request');
  const webResponse = qualified('web', 'Response');
  registry.registerModule(moduleSpec('web', [], [], [
    typeSpec('Server', [
      propertySpec('port', INT, false, 'Порт сервера, 0–65535 (по умолчанию 8080; 0 — попросить у системы свободный). Значение проверяется В МОМЕНТ ПРИСВАИВАНИЯ: за границами диапазона — читаемая ошибка там, где написано, а не при run(). После run() хранит фактический порт.'),
      propertySpec('host', STRING, false, 'Какие адреса слушать. По умолчанию "127.0.0.1" — только этот компьютер. "0.0.0.0" открывает программу ВСЕЙ локальной сети — включайте осознанно.'),
      propertySpec('is_running', BOOL, true, 'true, пока сервер запущен. Свойство доступно только для чтения.'),
      propertySpec('debug', BOOL, false, 'Режим отладки. По умолчанию false: когда обработчик падает, посетитель получает нейтральную страницу 500, а текст ошибки уходит только в консоль сервера — внутренности наружу не показывают. true возвращает текст ошибки и в ответ: удобно, пока автор сам себе посетитель; перед показом другим выключите.'),
    ], [
      functionSpec('on_get', [
        { name: 'path', type: STRING },
        { name: 'handler', type: ANY_TYPE },
      ], VOID, {
        documentation: 'Регистрирует обработчик GET-запросов на путь (например "/hello"). Сегмент в угловых скобках — параметр пути: "/post/<id>" совпадает с "/post/3", значение достаётся через req.param("id"). Точный путь побеждает шаблонный. Обработчик — функция вида void function(web.Request req, web.Response res). Повторная регистрация пути — ошибка.',
      }),
      functionSpec('on_post', [
        { name: 'path', type: STRING },
        { name: 'handler', type: ANY_TYPE },
      ], VOID, {
        documentation: 'Регистрирует обработчик POST-запросов на путь (параметры пути "<id>" работают как в on_get). Тело запроса — в req.body, поля HTML-формы — через req.form("имя").',
      }),
      functionSpec('serve_directory', [{ name: 'path', type: STRING }], VOID, {
        documentation: 'Раздаёт файлы папки как статику (только чтение, только GET, выход из папки закрыт). Адрес "/" отдаёт index.html. Маршруты on_get/on_post проверяются раньше статики.',
      }),
      functionSpec('run', [], VOID, {
        documentation: 'Запускает сервер и не возвращается: программа обслуживает запросы, пока её не остановят (Stop или Ctrl+C). Занятый порт — читаемая ошибка. Работает в консоли и VS Code; в Web IDE — честный отказ (браузер не может слушать порт). Куки и сессий у сервера нет: «кто сейчас вошёл» он не помнит между запросами, и передавать это приходится самим — параметром адреса или скрытым полем формы.',
      }),
    ]),
    typeSpec('Request', [
      propertySpec('path', STRING, true, 'Путь запроса, например "/hello". Свойство доступно только для чтения.'),
      propertySpec('body', STRING, true, 'Тело запроса (для POST). Свойство доступно только для чтения.'),
    ], [
      functionSpec('query', [{ name: 'name', type: STRING }], STRING, {
        documentation: 'Значение query-параметра адреса (?name=value) по имени; пустая строка, если параметра нет.',
      }),
      functionSpec('param', [{ name: 'name', type: STRING }], STRING, {
        documentation: 'Значение параметра пути из маршрута с угловыми скобками: для on_get("/post/<id>", …) и запроса "/post/3" вызов req.param("id") вернёт "3". Всегда строка (число делайте сами через to_int); пустая строка, если параметра нет.',
      }),
      functionSpec('form', [{ name: 'name', type: STRING }], STRING, {
        documentation: 'Значение поля HTML-формы из тела POST-запроса по имени поля (input name="…"). Кодированные проценты и плюсы-пробелы разбираются сами; пустая строка, если поля нет.',
      }),
    ]),
    typeSpec('Response', [
      propertySpec('status', INT, false, 'Код ответа, 100–599 (по умолчанию 200). Читается в момент отправки ответа.'),
    ], [
      functionSpec('send', [{ name: 'text', type: STRING }], VOID, {
        documentation: 'Отправляет текст ответа как HTML-страницу (text/html). Один ответ на один запрос: повторный send — ошибка.',
      }),
      functionSpec('send_json', [{ name: 'text', type: STRING }], VOID, {
        documentation: 'Отправляет текст ответа как JSON (application/json) — для программ-клиентов и http.get.',
      }),
      functionSpec('send_template', [
        { name: 'path', type: STRING },
        { name: 'values', type: jsonObject, defaultValue: 'null' },
      ], VOID, {
        minArguments: 1,
        documentation: 'Читает HTML-шаблон из файла (путь — как в file-библиотеке, без магических папок), подставляет значения из json.Object и отправляет страницу (text/html). В шаблоне: {{ключ}} и {{ключ.поле}} — подстановка (текст всегда экранируется: данные — текст, разметка живёт в шаблоне), {% for x in список %}…{% endfor %} — цикл по json.Array, {% if флаг %}…{% else %}…{% endif %} — ветвление по bool. Ошибка шаблона не роняет сервер: в страницу встаёт читаемый маркер [[ … ]]. Файл перечитывается на КАЖДЫЙ запрос, кеша нет: правку шаблона видно сразу, без перезапуска сервера — удобно на уроке и стоит помнить при большой нагрузке.',
      }),
      functionSpec('redirect', [{ name: 'path', type: STRING }], VOID, {
        documentation: 'Отправляет браузер на другой адрес: ответ 303 See Other с заголовком Location. Канон PRG: после успешной обработки POST-формы вызовите res.redirect на GET-страницу — тогда обновление страницы (F5) не отправит форму второй раз.',
      }),
    ]),
  ]));

  registry.registerModule(moduleSpec('channel', [], [], [
    typeSpec('Post', [
      propertySpec('is_open', BOOL, true, 'true, пока почтовое отделение открыто. Свойство доступно только для чтения.'),
      callbackPropertySpec('on_message', [
        callbackSpec([]),
        callbackSpec([STRING]),
      ], 'Обработчик входящего письма: вызывается с текстом письма, когда его отправила другая программа этого канала. Собственные письма не приходят.'),
    ], [
      functionSpec('open', [{ name: 'name', type: STRING }], VOID, {
        documentation: 'Открывает канал с именем: все программы этого компьютера, открывшие канал с тем же именем, слышат друг друга. Открытое отделение держит программу живой (как окно). Работает в Web IDE (между вкладками) и VS Code (между запусками одного окна); в консольном запуске — читаемый отказ.',
      }),
      functionSpec('send', [{ name: 'text', type: STRING }], VOID, {
        documentation: 'Отправляет письмо всем остальным участникам канала. Письмо себе не приходит. Письма не хранятся: кто открыл канал позже отправки — письмо не получит.',
      }),
      functionSpec('close', [], VOID, {
        documentation: 'Закрывает почтовое отделение: письма больше не приходят, программа может завершиться. Повторный close() безвреден.',
      }),
    ]),
  ]));

  registry.registerModule(moduleSpec('url', [
    functionSpec('open', [{ name: 'address', type: STRING }], VOID, {
      documentation: 'Открывает адрес в браузере. Поддерживаются только http и https. Работает в Web IDE, VS Code и консольном режиме.',
    }),
    functionSpec('scheme', [{ name: 'address', type: STRING }], STRING, {
      documentation: 'Протокол адреса без двоеточия: "https".',
    }),
    functionSpec('host', [{ name: 'address', type: STRING }], STRING, {
      documentation: 'Имя сайта: "www.youtube.com".',
    }),
    functionSpec('path', [{ name: 'address', type: STRING }], STRING, {
      documentation: 'Путь после имени сайта: "/watch".',
    }),
    functionSpec('query', [{ name: 'address', type: STRING }], STRING, {
      documentation: 'Строка параметров без "?": "v=dQw4w9WgXcQ&t=43".',
    }),
    functionSpec('fragment', [{ name: 'address', type: STRING }], STRING, {
      documentation: 'Часть адреса после "#" (якорь), без самой решётки.',
    }),
    functionSpec('port', [{ name: 'address', type: STRING }], INT, {
      documentation: 'Номер порта; если он не указан, возвращается стандартный для протокола (80 или 443).',
    }),
    functionSpec('query_value', [
      { name: 'address', type: STRING },
      { name: 'name', type: STRING },
    ], STRING, {
      documentation: 'Значение параметра из строки запроса; пустая строка, если параметра нет.',
    }),
    functionSpec('encode', [{ name: 'text', type: STRING }], STRING, {
      documentation: 'Процентное кодирование текста для вставки в адрес: "Привет" превращается в "%D0%9F%D1%80%D0%B8%D0%B2%D0%B5%D1%82".',
    }),
    functionSpec('decode', [{ name: 'text', type: STRING }], STRING, {
      documentation: 'Обратное преобразование процентного кодирования.',
    }),
    functionSpec('is_valid', [{ name: 'address', type: STRING }], BOOL, {
      documentation: 'Проверяет, что строка — полный веб-адрес: http:// или https://, две косые и имя сайта. Без схемы (www.example.org), с одной косой (https:/site), localhost:8080 или javascript:… — false. Это не обещание, что адрес существует и ответит.',
    }),
  ]));

  registry.registerModule(moduleSpec('encoding', [
    functionSpec('list_encodings', [], arrayType(STRING, null, true)),
    functionSpec('char_to_codepoint', [
      { name: 'character', type: CHAR },
    ], INT),
    functionSpec('codepoint_to_char', [
      { name: 'codepoint', type: INT },
    ], CHAR),
    functionSpec('encode', [
      { name: 'text', type: ANY_TYPE, acceptedTypes: [STRING, CHAR], acceptedDescription: 'string or char' },
      { name: 'encoding', type: STRING },
      { name: 'safe', type: BOOL, defaultValue: 'true' },
    ], arrayType(INT, null, true), {
      minArguments: 2,
      documentation: 'Превращает строку (или один символ) в байты. safe=false заменяет непредставимые символы знаком вопроса вместо остановки с ошибкой.',
    }),
    functionSpec('decode', [
      { name: 'codes', type: arrayType(INT, null, true) },
      { name: 'encoding', type: STRING },
      { name: 'safe', type: BOOL, defaultValue: 'true' },
    ], STRING, {
      minArguments: 2,
      documentation: 'Собирает строку из байтов. safe=false заменяет негодные байты символом \u{FFFD} вместо остановки с ошибкой.',
    }),
    functionSpec('is_valid', [
      { name: 'codes', type: arrayType(INT, null, true) },
      { name: 'encoding', type: STRING },
    ], BOOL, {
      documentation: 'Можно ли прочитать эти байты в этой кодировке без ошибок — проверка перед decode() вместо try/catch.',
    }),
    functionSpec('convert', [
      { name: 'codes', type: arrayType(INT, null, true) },
      { name: 'from', type: STRING },
      { name: 'to', type: STRING },
      { name: 'safe', type: BOOL, defaultValue: 'true' },
    ], arrayType(INT, null, true), {
      minArguments: 3,
      documentation: 'Перекодирует байты из одной кодировки в другую (decode + encode одним вызовом). Строго; safe=false — потери знаками ? и \u{FFFD}.',
    }),
    functionSpec('guess', [{ name: 'codes', type: arrayType(INT, null, true) }], STRING, {
      documentation: 'Угадывает кодировку байтов: "ascii", "utf-8" или одна из кириллических страниц (windows-1251, koi8-r, cp866, mac-cyrillic, iso-8859-5, koi8-u) — по тому, похож ли текст на русский. Пустая строка, когда уверенности нет: угадывание не выдаёт себя за знание.',
    }),
    functionSpec('to_base64', [{ name: 'codes', type: arrayType(INT, null, true) }], STRING, {
      documentation: 'Записывает байты текстом Base64 (буквы, цифры, + и /, дополнение =). Это транспортное кодирование байтов, а не кодировка символов — поэтому его нет в list_encodings().',
    }),
    functionSpec('from_base64', [{ name: 'text', type: STRING }], arrayType(INT, null, true), {
      documentation: 'Разбирает текст Base64 обратно в байты; пробелы и переносы строк пропускаются, чужой символ или неверная длина — ошибка выполнения.',
    }),
  ]));

  registry.registerModule(moduleSpec('json', [
    functionSpec('is_valid', [{ name: 'text', type: STRING }], BOOL),
    functionSpec('parse', [{ name: 'text', type: STRING }], jsonValue),
    functionSpec('Value', [{ name: 'value', type: ANY_TYPE, defaultValue: 'null', rejectsClassObjects: true }], jsonValue, {
      minArguments: 0,
      documentation: 'Создаёт JSON-значение. Вызов без аргумента создаёт JSON null. Объект пользовательского класса завернуть нельзя — соберите json.Object из его полей.',
    }),
  ], [], [
    typeSpec('Value', [], [
      functionSpec('is_null', [], BOOL),
      functionSpec('is_string', [], BOOL),
      functionSpec('is_int', [], BOOL),
      functionSpec('is_float', [], BOOL),
      functionSpec('is_bool', [], BOOL),
      functionSpec('is_object', [], BOOL),
      functionSpec('is_array', [], BOOL),
      functionSpec('to_string', [], STRING),
      functionSpec('to_int', [], INT),
      functionSpec('to_int64', [], typesInt64),
      functionSpec('to_uint64', [], typesUint64),
      functionSpec('to_float', [], FLOAT),
      functionSpec('to_bool', [], BOOL),
      functionSpec('to_object', [], jsonObject),
      functionSpec('to_array', [], jsonArray),
      functionSpec('set_null', [], VOID),
      functionSpec('set_string', [{ name: 'value', type: STRING }], VOID),
      functionSpec('set_int', [{ name: 'value', type: INT }], VOID),
      functionSpec('set_float', [{ name: 'value', type: FLOAT }], VOID),
      functionSpec('set_bool', [{ name: 'value', type: BOOL }], VOID),
      functionSpec('set_object', [{ name: 'value', type: jsonObject }], VOID),
      functionSpec('set_array', [{ name: 'value', type: jsonArray }], VOID),
      functionSpec('to_json', [], STRING),
      functionSpec('to_pretty_json', [{ name: 'indent', type: INT, defaultValue: '2' }], STRING, {
        minArguments: 0,
      }),
    ], undefined, true),
    typeSpec('Object', [
      propertySpec('length', INT, true, 'Количество ключей в объекте. Свойство доступно только для чтения.'),
    ], [
      functionSpec('has', [{ name: 'key', type: STRING }], BOOL),
      functionSpec('get', [{ name: 'key', type: STRING }], jsonValue),
      functionSpec('add', [{ name: 'key', type: STRING }, { name: 'value', type: jsonValue }], VOID),
      functionSpec('set', [{ name: 'key', type: STRING }, { name: 'value', type: jsonValue }], VOID),
      functionSpec('remove', [{ name: 'key', type: STRING }], VOID),
      functionSpec('keys', [], arrayType(STRING, null, true)),
    ], jsonValue),
    typeSpec('Array', [
      propertySpec('length', INT, true, 'Количество элементов в массиве. Свойство доступно только для чтения.'),
    ], [
      functionSpec('at', [{ name: 'index', type: INT }], jsonValue),
      functionSpec('set', [{ name: 'index', type: INT }, { name: 'value', type: jsonValue }], VOID),
      functionSpec('add', [{ name: 'value', type: jsonValue }], VOID),
      functionSpec('insert', [{ name: 'index', type: INT }, { name: 'value', type: jsonValue }], VOID),
      functionSpec('pop', [], jsonValue),
      functionSpec('remove', [{ name: 'index', type: INT }], VOID),
      functionSpec('clear', [], VOID),
    ], jsonValue),
  ]));

  registry.registerModule(moduleSpec('xml', [
    functionSpec('parse_xml', [{ name: 'text', type: STRING }], xmlNode, {
      documentation: 'Разбирает строгий XML в дерево узлов. Ошибка разметки — честная остановка с позицией строки и столбца внутри текста.',
    }),
    functionSpec('parse_html', [{ name: 'text', type: STRING }], xmlNode, {
      documentation: 'Разбирает HTML, прощая вольности настоящего веба: незакрытые <li> и <p>, одиночные <img>, атрибуты без кавычек, любой регистр тегов.',
    }),
  ], [], [
    typeSpec('Node', [
      propertySpec('tag', STRING, true, 'Имя тега. У корня документа — "#document".'),
      propertySpec('text', STRING, true, 'Весь текст внутри узла, со всех уровней вложенности, с раскрытыми сущностями.'),
      propertySpec('children', arrayType(xmlNode, null, true), true, 'Дети-элементы узла. Текстовые куски сюда не входят — их собирает text.'),
    ], [
      functionSpec('attr', [{ name: 'name', type: STRING }], STRING, {
        documentation: 'Значение атрибута; пустая строка, если атрибута нет.',
      }),
      functionSpec('has_attr', [{ name: 'name', type: STRING }], BOOL),
      functionSpec('find_all', [{ name: 'tag', type: STRING }], arrayType(xmlNode, null, true), {
        documentation: 'Все потомки-теги с этим именем на любой глубине; пустой список — не ошибка.',
      }),
      functionSpec('first', [{ name: 'tag', type: STRING }], xmlNode, {
        documentation: 'Первый потомок-тег с этим именем; если такого нет — ошибка выполнения.',
      }),
      functionSpec('has', [{ name: 'tag', type: STRING }], BOOL),
    ]),
  ]));

  registry.registerModule(moduleSpec('csv', [
    functionSpec('parse', [
      { name: 'text', type: STRING },
      { name: 'separator', type: STRING },
    ], csvTable, {
      minArguments: 1,
      documentation: 'Разбирает текст CSV в таблицу: первая строка — заголовки колонок. Разделитель угадывается по первой строке (; , или табуляция) и запоминается в таблице; второй аргумент задаёт его явно. Кавычки, «""» и переносы строк внутри кавычек понимаются; BOM Excel пропускается.',
    }),
    functionSpec('read', [
      { name: 'path', type: STRING },
      { name: 'separator', type: STRING, defaultValue: '""' },
      { name: 'encoding', type: STRING, defaultValue: '"utf-8"' },
    ], csvTable, {
      minArguments: 1,
      documentation: 'Читает CSV-файл проекта в таблицу — как csv.parse над содержимым файла. Кодировка по умолчанию UTF-8; файл русского Excel читайте с encoding="windows-1251". Отсутствующий файл или чужая кодировка — ошибка выполнения.',
    }),
    functionSpec('write', [
      { name: 'path', type: STRING },
      { name: 'table', type: csvTable },
      { name: 'encoding', type: STRING, defaultValue: '"utf-8"' },
    ], VOID, {
      minArguments: 2,
      documentation: 'Записывает таблицу в файл проекта: заголовок и строки, разделитель — table.separator; ячейки с разделителем, кавычками или переносами строк берутся в кавычки. Кодировка по умолчанию UTF-8 (для Excel — "windows-1251"). Существующий файл перезаписывается.',
    }),
  ], [], [
    typeSpec('Table', [
      propertySpec('row_count', INT, true, 'Сколько строк данных в таблице (заголовок не считается).'),
      propertySpec('column_count', INT, true, 'Сколько колонок в заголовке.'),
      propertySpec('columns', arrayType(STRING, null, true), true, 'Имена колонок по порядку — копия заголовка.'),
      propertySpec('separator', STRING, false, 'Разделитель ячеек — один символ. После csv.parse/csv.read — угаданный или заданный; у новой таблицы ";". Им пишут to_string() и csv.write().'),
    ], [
      functionSpec('set_columns', [], VOID, {
        variadic: true,
        variadicTypes: [STRING],
        minArguments: 1,
        documentation: 'Задаёт заголовки колонок; строки при этом удаляются.',
      }),
      functionSpec('add_row', [], VOID, {
        variadic: true,
        variadicTypes: [STRING],
        minArguments: 1,
        documentation: 'Добавляет строку. Значений должно быть ровно столько, сколько колонок; числа переводите через to_string().',
      }),
      functionSpec('get', [
        { name: 'row', type: INT },
        { name: 'column', type: STRING },
      ], STRING, {
        documentation: 'Ячейка по номеру строки (с нуля) и имени колонки. Всегда строка: число получите через to_int(). Нет такой колонки или строки — ошибка выполнения.',
      }),
      functionSpec('set', [
        { name: 'row', type: INT },
        { name: 'column', type: STRING },
        { name: 'text', type: STRING },
      ], VOID, {
        documentation: 'Заменяет текст одной ячейки.',
      }),
      functionSpec('row', [{ name: 'row', type: INT }], arrayType(STRING, null, true), {
        documentation: 'Все ячейки строки по порядку колонок — копия.',
      }),
      functionSpec('column', [{ name: 'column', type: STRING }], arrayType(STRING, null, true), {
        documentation: 'Все значения одной колонки сверху вниз — копия.',
      }),
      functionSpec('has_column', [{ name: 'column', type: STRING }], BOOL, {
        documentation: 'Есть ли колонка с таким именем — проверка перед get().',
      }),
      functionSpec('find', [
        { name: 'column', type: STRING },
        { name: 'text', type: STRING },
      ], INT, {
        documentation: 'Номер первой строки, где в колонке стоит ровно этот текст; -1, если такой нет.',
      }),
      functionSpec('remove_row', [{ name: 'row', type: INT }], VOID, {
        documentation: 'Удаляет строку по номеру (с нуля).',
      }),
      functionSpec('clear', [], VOID, {
        documentation: 'Удаляет все строки, заголовок остаётся.',
      }),
      functionSpec('to_string', [], STRING, {
        documentation: 'Таблица как текст CSV — тем же, что запишет csv.write().',
      }),
    ]),
  ]));

  registry.registerModule(moduleSpec('sqlite', [
    functionSpec('open', [{ name: 'path', type: STRING }], sqliteDatabase),
  ], [], [
    typeSpec('Database', [
      propertySpec('path', STRING, true),
      propertySpec('is_open', BOOL, true),
      propertySpec('in_transaction', BOOL, true),
    ], [
      functionSpec('execute', [{ name: 'sql', type: STRING }], sqliteResult),
      functionSpec('prepare', [{ name: 'sql', type: STRING }], sqliteStatement),
      functionSpec('exec_script', [{ name: 'sql', type: STRING }], VOID),
      functionSpec('begin_transaction', [], VOID),
      functionSpec('commit', [], VOID),
      functionSpec('rollback', [], VOID),
      functionSpec('close', [], VOID),
    ]),
    typeSpec('Statement', [
      propertySpec('sql', STRING, true),
      propertySpec('is_open', BOOL, true),
    ], [
      functionSpec('bind', [{ name: 'name', type: STRING }, { name: 'value', type: ANY_TYPE }], VOID),
      functionSpec('bind_int', [{ name: 'name', type: STRING }, { name: 'value', type: INT }], VOID),
      functionSpec('bind_int64', [{ name: 'name', type: STRING }, { name: 'value', type: typesInt64 }], VOID),
      functionSpec('bind_float', [{ name: 'name', type: STRING }, { name: 'value', type: FLOAT }], VOID),
      functionSpec('bind_string', [{ name: 'name', type: STRING }, { name: 'value', type: STRING }], VOID),
      functionSpec('bind_bool', [{ name: 'name', type: STRING }, { name: 'value', type: BOOL }], VOID),
      functionSpec('bind_null', [{ name: 'name', type: STRING }], VOID),
      functionSpec('execute', [], sqliteResult),
      functionSpec('clear_bindings', [], VOID),
      functionSpec('close', [], VOID),
    ]),
    typeSpec('Result', [
      propertySpec('is_open', BOOL, true),
      propertySpec('has_rows', BOOL, true, 'true, если в ответе есть хотя бы одна строка. У пустого SELECT — false, поэтому проверка \'если ничего не нашлось\' пишется прямо: if (rows.has_rows) … else … . У запросов, которые строк не возвращают (INSERT, UPDATE, DELETE), тоже false — там смотрят affected_rows.'),
      propertySpec('affected_rows', INT, true),
      propertySpec('last_insert_id', sqliteValue, true),
    ], [
      functionSpec('next', [], BOOL),
      functionSpec('get', [{ name: 'column', type: STRING }], sqliteValue),
      functionSpec('is_null', [{ name: 'column', type: STRING }], BOOL),
      functionSpec('get_int', [{ name: 'column', type: STRING }], INT),
      functionSpec('get_int64', [{ name: 'column', type: STRING }], typesInt64),
      functionSpec('get_float', [{ name: 'column', type: STRING }], FLOAT),
      functionSpec('get_string', [{ name: 'column', type: STRING }], STRING),
      functionSpec('get_bool', [{ name: 'column', type: STRING }], BOOL),
      functionSpec('column_count', [], INT),
      functionSpec('column_name', [{ name: 'index', type: INT }], STRING),
      functionSpec('close', [], VOID),
    ]),
    typeSpec('Value', [], [
      functionSpec('is_null', [], BOOL),
      functionSpec('is_int', [], BOOL),
      functionSpec('is_float', [], BOOL),
      functionSpec('is_string', [], BOOL),
      functionSpec('to_int', [], INT),
      functionSpec('to_int64', [], typesInt64),
      functionSpec('to_float', [], FLOAT),
      functionSpec('to_string', [], STRING),
      functionSpec('to_bool', [], BOOL),
    ], undefined, true),
  ]));

  registry.registerModule(moduleSpec('audio', [], [], [
    typeSpec('Melody', [
      propertySpec('instrument', STRING, false, 'Форма волны: "sine" (по умолчанию, мягкий), "square" (игровая приставка), "triangle", "saw". Другое значение — ошибка выполнения.'),
      propertySpec('tempo', FLOAT, false, 'Темп в ударах в минуту (20–400, по умолчанию 120): длительности нот заданы в долях, одна доля при 120 — полсекунды.'),
      propertySpec('volume', FLOAT, false, 'Громкость 0.0–1.0.'),
      propertySpec('loop', BOOL, false, 'true — играть по кругу, пока не остановят (фоновая музыка без файла).'),
      propertySpec('is_playing', BOOL, true),
      propertySpec('duration', FLOAT, true, 'Длительность мелодии в секундах — по темпу и долям.'),
    ], [
      functionSpec('add_note', [
        { name: 'note', type: STRING },
        { name: 'beats', type: FLOAT },
      ], VOID, {
        documentation: 'Добавляет ноту: имя — до, ре, ми, фа, соль, ля, си (или C…B), октава цифрой после имени (без цифры — четвёртая, «ля» = 440 Гц), полутоны # и b: "фа#5", "сиb". Длительность — в долях при текущем tempo.',
      }),
      functionSpec('add_rest', [{ name: 'beats', type: FLOAT }], VOID, {
        documentation: 'Добавляет паузу заданной длины в долях.',
      }),
      functionSpec('add_frequency', [
        { name: 'frequency', type: FLOAT },
        { name: 'beats', type: FLOAT },
      ], VOID, {
        documentation: 'Добавляет звук заданной частоты в герцах (20–20000) — для физики звука и «бипов» в играх.',
      }),
      functionSpec('add_notes', [{ name: 'text', type: STRING }], VOID, {
        documentation: 'Мелодия текстом: ноты через пробел, длина после двоеточия в долях, «-» — пауза, «|» — просто украшение: "ми ми фа соль | соль фа ми ре | до:2 -:1".',
      }),
      functionSpec('transpose', [{ name: 'semitones', type: INT }], VOID, {
        documentation: 'Сдвигает все ноты на столько полутонов (-48…48): +12 — на октаву выше.',
      }),
      functionSpec('clear', [], VOID, {
        documentation: 'Удаляет все ноты.',
      }),
      functionSpec('play', [], VOID, {
        documentation: 'Играет мелодию — как Sound: повторный вызов накладывает вторую копию. Пустая мелодия — ошибка выполнения.',
      }),
      functionSpec('pause', [], VOID),
      functionSpec('resume', [], VOID),
      functionSpec('stop', [], VOID),
      functionSpec('export_to_file', [{ name: 'path', type: STRING }], VOID, {
        documentation: 'Записывает мелодию в WAV-файл проекта (имя — с .wav). Работает и при запуске в консоли: программа сочиняет файл, который можно послушать в инспекторе Web IDE или загрузить в audio.Sound.',
      }),
    ]),
    typeSpec('Sound', [
      propertySpec('src', STRING, true),
      propertySpec('duration', FLOAT, true),
      propertySpec('volume', FLOAT),
      propertySpec('is_playing', BOOL, true),
    ], [
      functionSpec('load_from_file', [{ name: 'path', type: STRING }], VOID, {
        documentation: 'Загружает аудиофайл или сообщает понятную runtime error. Формат определяется ПО СОДЕРЖИМОМУ файла (WAV, MP3, OGG) — как у картинок и шрифтов: переименовать чужой файл в .wav не поможет, и молча «загрузить» не-звук нельзя.',
      }),
      functionSpec('play', [], VOID),
      functionSpec('pause', [], VOID),
      functionSpec('resume', [], VOID),
      functionSpec('stop', [], VOID),
    ]),
    typeSpec('Music', [
      propertySpec('src', STRING, true),
      propertySpec('duration', FLOAT, true),
      propertySpec('position', FLOAT),
      propertySpec('volume', FLOAT),
      propertySpec('loop', BOOL),
      propertySpec('is_playing', BOOL, true),
      callbackPropertySpec('on_finished', [
        callbackSpec([]),
        callbackSpec([audioMusic]),
      ]),
    ], [
      functionSpec('load_from_file', [{ name: 'path', type: STRING }], VOID, {
        documentation: 'Загружает аудиофайл или сообщает понятную runtime error. Формат определяется ПО СОДЕРЖИМОМУ файла (WAV, MP3, OGG) — как у картинок и шрифтов: переименовать чужой файл в .wav не поможет, и молча «загрузить» не-звук нельзя.',
      }),
      functionSpec('play', [], VOID),
      functionSpec('pause', [], VOID),
      functionSpec('resume', [], VOID),
      functionSpec('stop', [], VOID),
    ]),
  ]));

  registry.registerModule(moduleSpec('turtle', [
    functionSpec('setup', [
      { name: 'width', type: INT },
      { name: 'height', type: INT },
    ], VOID, {
      documentation: 'Задаёт размер черепашьего поля в пикселях (по умолчанию 600×600).',
    }),
    functionSpec('title', [{ name: 'text', type: STRING }], VOID, {
      documentation: 'Заголовок окна черепашьего поля.',
    }),
    functionSpec('bg_color', [{ name: 'color', type: COLOR }], VOID, {
      documentation: 'Цвет фона поля (по умолчанию белый).',
    }),
    functionSpec('clear', [], VOID, {
      documentation: 'Стирает все следы на поле. Черепахи остаются на своих местах.',
    }),
    functionSpec('save_svg', [{ name: 'path', type: STRING }], VOID, {
      documentation: 'Сохраняет рисунок в SVG-файл. Работает и без окна — например, в консольной программе.',
    }),
  ], [], [
    typeSpec('Turtle', [
      propertySpec('x', FLOAT, true, 'Где я по горизонтали. Центр поля — 0, вправо — больше.'),
      propertySpec('y', FLOAT, true, 'Где я по вертикали. Центр поля — 0, вверх — больше.'),
      propertySpec('heading', FLOAT, true, 'Куда я смотрю, в градусах: 0 — вправо, 90 — вверх.'),
      propertySpec('is_down', BOOL, true, 'Опущено ли перо. Меняется методами pen_up() и pen_down().'),
      propertySpec('pen_color', COLOR, false, 'Цвет пера — им рисуются линии и подписи.'),
      propertySpec('pen_width', INT, false, 'Толщина пера в пикселях, от 1 до 100 (по умолчанию 2).'),
      propertySpec('fill_color', COLOR, false, 'Цвет заливки для begin_fill()/end_fill().'),
      propertySpec('speed', INT, false, 'Скорость черепахи: 1 (черепашья) … 10 (спринт), 0 — мгновенно. По умолчанию 6.'),
      propertySpec('visible', BOOL, false, 'Видна ли сама черепашка. След остаётся в любом случае.'),
    ], [
      functionSpec('forward', [{ name: 'distance', type: FLOAT }], VOID, {
        documentation: 'Ползти вперёд на distance пикселей. С опущенным пером — рисуя линию.',
      }),
      functionSpec('back', [{ name: 'distance', type: FLOAT }], VOID, {
        documentation: 'Ползти назад, не поворачиваясь.',
      }),
      functionSpec('left', [{ name: 'angle', type: FLOAT }], VOID, {
        documentation: 'Повернуться налево (против часовой стрелки) на angle градусов.',
      }),
      functionSpec('right', [{ name: 'angle', type: FLOAT }], VOID, {
        documentation: 'Повернуться направо (по часовой стрелке) на angle градусов.',
      }),
      functionSpec('set_heading', [{ name: 'angle', type: FLOAT }], VOID, {
        documentation: 'Повернуться носом ТОЧНО на угол angle, откуда бы черепаха ни смотрела: 0 — вправо, 90 — вверх, 180 — влево, 270 — вниз. Поворачивает по кратчайшей дуге.',
      }),
      functionSpec('goto', [
        { name: 'x', type: FLOAT },
        { name: 'y', type: FLOAT },
      ], VOID, {
        documentation: 'Переползти в точку (x, y). С опущенным пером — рисуя линию.',
      }),
      functionSpec('home', [], VOID, {
        documentation: 'Вернуться в центр поля и посмотреть вправо.',
      }),
      functionSpec('pen_up', [], VOID, {
        documentation: 'Поднять перо: движения перестают оставлять след.',
      }),
      functionSpec('pen_down', [], VOID, {
        documentation: 'Опустить перо: движения снова рисуют.',
      }),
      functionSpec('dot', [{ name: 'size', type: INT, defaultValue: '8' }], VOID, {
        minArguments: 0,
        documentation: 'Поставить круглую кляксу цвета пера диаметром size.',
      }),
      functionSpec('write', [{ name: 'text', type: STRING }], VOID, {
        documentation: 'Подписать текущую точку текстом цвета пера.',
      }),
      functionSpec('begin_fill', [], VOID, {
        documentation: 'Начать запоминать контур. Всё, что черепаха обойдёт до end_fill(), зальётся fill_color.',
      }),
      functionSpec('end_fill', [], VOID, {
        documentation: 'Закончить контур и залить его цветом fill_color.',
      }),
    ]),
  ]));

  registry.registerModule(moduleSpec('image', [], [], [
    typeSpec('Image', [
      propertySpec('src', STRING, true),
      propertySpec('width', INT, true),
      propertySpec('height', INT, true),
      propertySpec('format', STRING, true),
      propertySpec('has_alpha', BOOL, true),
      propertySpec('is_loaded', BOOL, true),
    ]),
    typeSpec('Static', [], [
      functionSpec('load_from_file', [{ name: 'path', type: STRING }], VOID),
      functionSpec('scale', [
        { name: 'x', type: FLOAT },
        { name: 'y', type: FLOAT },
      ], imageStatic),
      functionSpec('rotate', [{ name: 'angle', type: INT }], imageStatic),
      functionSpec('tint', [{ name: 'color', type: COLOR }], imageStatic),
      functionSpec('with_opacity', [{ name: 'opacity', type: FLOAT }], imageStatic),
      functionSpec('desaturate', [{ name: 'amount', type: FLOAT, defaultValue: '1.0' }], imageStatic, {
        minArguments: 0,
      }),
      functionSpec('crop', [
        { name: 'x', type: INT },
        { name: 'y', type: INT },
        { name: 'width', type: INT },
        { name: 'height', type: INT },
      ], imageStatic),
      functionSpec('export_to_file', [{ name: 'path', type: STRING }], VOID),
    ], imageImage),
    typeSpec('Vector', [
      propertySpec('src', STRING, true, 'Путь к загруженному SVG-файлу.'),
      propertySpec('width', INT, true, 'Родная ширина из viewBox или атрибутов SVG. Вектор можно растрировать любым размером — это лишь паспорт.'),
      propertySpec('height', INT, true, 'Родная высота из viewBox или атрибутов SVG.'),
      propertySpec('is_loaded', BOOL, true),
    ], [
      functionSpec('load_from_file', [{ name: 'path', type: STRING }], VOID, {
        documentation: 'Загружает векторную картинку из SVG-файла (например, сохранённого черепахой) или сообщает понятную runtime error.',
      }),
      functionSpec('to_static', [
        { name: 'width', type: INT },
        { name: 'height', type: INT, defaultValue: '0' },
      ], imageStatic, {
        minArguments: 1,
        documentation: 'Печатает вектор растровой картинкой image.Static. height опущен — считается из пропорций; заданы оба — картинка вписывается без искажений (поля прозрачные). Дальше — вся растровая семья: ImageBox, спрайты, export_to_file().',
      }),
    ]),
    typeSpec('Bitmap', [
      propertySpec('src', STRING, true),
      propertySpec('width', INT, true),
      propertySpec('height', INT, true),
      propertySpec('format', STRING, true),
      propertySpec('has_alpha', BOOL, true),
      propertySpec('is_created', BOOL, true, 'Показывает, создан или загружен ли изменяемый растр.'),
    ], [
      functionSpec('create', [
        { name: 'width', type: INT },
        { name: 'height', type: INT },
        { name: 'fill', type: COLOR, defaultValue: 'colors.TRANSPARENT' },
      ], VOID, {
        minArguments: 2,
        documentation: 'Создаёт пустой изменяемый RGBA-растр указанного размера.',
      }),
      functionSpec('load_from_file', [{ name: 'path', type: STRING }], VOID, {
        documentation: 'Загружает статичное растровое изображение для попиксельного изменения.',
      }),
      functionSpec('create_from_image', [{ name: 'source', type: imageStatic }], VOID, {
        documentation: 'Создаёт независимую изменяемую копию image.Static.',
      }),
      functionSpec('get_pixel', [
        { name: 'x', type: INT },
        { name: 'y', type: INT },
      ], COLOR),
      functionSpec('set_pixel', [
        { name: 'x', type: INT },
        { name: 'y', type: INT },
        { name: 'color', type: COLOR },
      ], VOID),
      functionSpec('fill', [{ name: 'color', type: COLOR }], VOID),
      functionSpec('fill_rect', [
        { name: 'x', type: INT },
        { name: 'y', type: INT },
        { name: 'width', type: INT },
        { name: 'height', type: INT },
        { name: 'color', type: COLOR },
      ], VOID),
      functionSpec('to_static', [], imageStatic, {
        documentation: 'Создаёт неизменяемый snapshot для ImageBox, Sprite и переиспользования.',
      }),
      functionSpec('export_to_file', [{ name: 'path', type: STRING }], VOID),
    ]),
    typeSpec('Animation', [
      propertySpec('frame_count', INT, true),
      propertySpec('frame_duration', FLOAT, true),
      propertySpec('has_uniform_frame_duration', BOOL, true),
    ], [
      functionSpec('load_from_file', [{ name: 'path', type: STRING }], VOID),
      functionSpec('get_frame', [{ name: 'index', type: INT }], imageStatic),
      functionSpec('get_frame_duration', [{ name: 'index', type: INT }], FLOAT),
      functionSpec('create_from_frames', [
        { name: 'frames', type: arrayType(imageStatic, null, true) },
        { name: 'frame_duration', type: FLOAT },
      ], VOID),
      functionSpec('export_to_file', [{ name: 'path', type: STRING }], VOID),
    ], imageImage),
  ]));

  registry.registerModule(moduleSpec('fonts', [], [], [
    typeSpec('Font', [
      propertySpec('src', STRING, true),
      propertySpec('format', STRING, true),
      propertySpec('is_loaded', BOOL, true),
    ], [
      functionSpec('load_from_file', [{ name: 'path', type: STRING }], VOID, {
        documentation: 'Загружает TTF, OTF, WOFF или WOFF2 и определяет формат по содержимому файла.',
      }),
    ]),
  ]));

  registry.registerModule(moduleSpec('gui', [], [], [
    typeSpec('Window', [
      ...positioned,
      ...inheritableColorRoles,
      propertySpec('font', fontsFont),
      ...fontSized,
      propertySpec('title', STRING),
      propertySpec('theme', STRING, false,
        'Тема оформления окна и всех его виджетов: "default", "breeze", "oxygen" (светлые), "idyllium", "dracula", "nord" (тёмные; "nord" — с 1.6.5); другое значение — ошибка выполнения. Самый низкий приоритет — прямые свойства виджета и IdySS перекрывают тему.'),
      ...styleable,
      ...pointerEventsFor(guiWindow),
      ...focusEventsFor(guiWindow),
      ...keyEventsFor(guiWindow),
      callbackPropertySpec('on_move', [callbackSpec([]), callbackSpec([guiWindow])],
        'Окно перетащили за шапку; x и y к этому моменту уже новые.'),
      // Вопрос «закрывать ли?»: bool-обработчик отвечает, void-обработчик
      // просто успевает сделать своё (сохранить файл) — окно закроется.
      callbackPropertySpec('on_close', [
        callbackSpec([], BOOL),
        callbackSpec([guiWindow], BOOL),
        callbackSpec([]),
        callbackSpec([guiWindow]),
      ], 'Срабатывает, когда пользователь нажал крестик окна, — до закрытия. Обработчик вида bool function() отвечает, закрывать ли: true — окно закрывается, false — остаётся открытым (например, пока не сохранён файл). Обработчик без результата (void function()) только делает своё дело, окно закроется. Метод close() из кода обработчик не вызывает; кнопка «Остановить» в среде — тоже.'),
    ], [
      functionSpec('add_child', [guiChildParameter], VOID, { documentation: 'Кладёт виджет внутрь. Виджет нельзя положить внутрь самого себя или внутрь своего же ребёнка — у такого дерева не было бы конца, и рантайм честно об этом скажет.' }),
      functionSpec('show', [], VOID),
      functionSpec('close', [], VOID, {
        documentation: 'Закрывает окно сразу, не спрашивая on_close: программа решила сама. Когда закрыто последнее окно, программа завершается.',
      }),
    ]),
    typeSpec('Widget', [
      ...positioned,
      ...widgetState,
      ...styleable,
      ...inheritableColorRoles,
      propertySpec('font', fontsFont),
    ]),
    typeSpec('Canvas', [
      ...positioned,
      ...widgetState,
      propertySpec('framerate_limit', INT),
      // Формы — как у остальных виджетов: без параметров, с холстом, с холстом и событием.
      callbackPropertySpec('on_init', [callbackSpec([]), callbackSpec([guiCanvas])]),
      callbackPropertySpec('on_key_pressed', [callbackSpec([]), callbackSpec([guiCanvas]), callbackSpec([guiCanvas, guiKeyboardEvent])],
        'Клавишу нажали, когда холст активен (над ним была мышь или по нему щёлкнули). evt.key — "W", "7", "ArrowLeft", "Enter"; evt.ctrl, evt.shift, evt.alt — модификаторы. После холста событие получает его окно.'),
      callbackPropertySpec('on_key_released', [callbackSpec([]), callbackSpec([guiCanvas]), callbackSpec([guiCanvas, guiKeyboardEvent])]),
      callbackPropertySpec('on_mouse_pressed', [callbackSpec([]), callbackSpec([guiCanvas]), callbackSpec([guiCanvas, guiMouseEvent])],
        'Кнопку мыши нажали над холстом. evt.x, evt.y — в координатах холста; evt.mouse_button — "LEFT", "RIGHT", "MIDDLE"; evt.ctrl, evt.shift, evt.alt.'),
      callbackPropertySpec('on_mouse_released', [callbackSpec([]), callbackSpec([guiCanvas]), callbackSpec([guiCanvas, guiMouseEvent])]),
      callbackPropertySpec('on_mouse_move', [callbackSpec([]), callbackSpec([guiCanvas]), callbackSpec([guiCanvas, guiMouseEvent])]),
      callbackPropertySpec('on_mouse_scroll', [callbackSpec([]), callbackSpec([guiCanvas]), callbackSpec([guiCanvas, guiMouseScrollEvent])]),
      callbackPropertySpec('on_mouse_enter', [callbackSpec([]), callbackSpec([guiCanvas])], 'Курсор вошёл на холст.'),
      callbackPropertySpec('on_mouse_leave', [callbackSpec([]), callbackSpec([guiCanvas])], 'Курсор ушёл с холста.'),
      callbackPropertySpec('on_click', [callbackSpec([]), callbackSpec([guiCanvas])], 'Щелчок по холсту (нажали и отпустили на месте). Координаты — в on_mouse_pressed.'),
      callbackPropertySpec('on_update', [callbackSpec([]), callbackSpec([guiCanvas]), callbackSpec([guiCanvas, FLOAT])],
        'Вызывается каждый кадр; второй параметр — время кадра в секундах. Кадр сам ничего не стирает: нарисованное раньше остаётся на холсте, пока его не закрасит fill() или не уберёт clear(). Поэтому обычный кадр начинается с canvas.fill(цвет); без него за движущейся фигурой потянется шлейф.'),
    ], [
      functionSpec('clear', [], VOID, {
        documentation: 'Стирает весь рисунок: холст возвращается к своему background_color (если он не задан — к чёрному).',
      }),
      functionSpec('fill', [{ name: 'color', type: COLOR }], VOID, {
        documentation: 'Заливает весь холст цветом поверх нарисованного. Непрозрачный цвет стирает прошлое целиком — так начинают кадр. Полупрозрачный (colors.RGBA) только притеняет его: приём «затухающий след» — заливайте так каждый кадр, и за фигурами потянется гаснущий хвост. Рисунок на холсте копится; на экране это дёшево (предпросмотр хранит картинку между кадрами), но полный список нарисованного живёт в программе, пока его не начнёт заново непрозрачная заливка или clear().',
      }),
      functionSpec('draw', [{
        name: 'object',
        type: drawableDrawable,
        acceptedTypes: [drawableDrawable],
        acceptedDescription: 'drawable object',
      }], VOID),
      functionSpec('to_static', [
        { name: 'x', type: INT, defaultValue: '0' },
        { name: 'y', type: INT, defaultValue: '0' },
        { name: 'width', type: INT, defaultValue: '0' },
        { name: 'height', type: INT, defaultValue: '0' },
      ], imageStatic, {
        minArguments: 0,
        documentation: 'Снимок текущей картинки холста как image.Static. Без аргументов — весь холст; иначе прямоугольная область (нули ширины/высоты — «до края»). Дальше вся растровая семья: export_to_file, спрайты, ImageBox. Требует растеризатора хоста (Web IDE); в консольном запуске используйте save_svg().',
      }),
      functionSpec('export_to_file', [
        { name: 'path', type: STRING },
        { name: 'x', type: INT, defaultValue: '0' },
        { name: 'y', type: INT, defaultValue: '0' },
        { name: 'width', type: INT, defaultValue: '0' },
        { name: 'height', type: INT, defaultValue: '0' },
      ], VOID, {
        minArguments: 1,
        documentation: 'Снимок холста сразу в файл; формат по расширению (png/jpeg/webp/gif). Сахар над to_static() + Static.export_to_file(). Область — как у to_static().',
      }),
      functionSpec('save_svg', [
        { name: 'path', type: STRING },
        { name: 'x', type: INT, defaultValue: '0' },
        { name: 'y', type: INT, defaultValue: '0' },
        { name: 'width', type: INT, defaultValue: '0' },
        { name: 'height', type: INT, defaultValue: '0' },
      ], VOID, {
        minArguments: 1,
        documentation: 'Сохраняет текущую картинку холста в SVG-файл. Работает на всех платформах, включая консольный запуск (жанр turtle.save_svg) — путь для длинных симуляций с автосейвом кадров. Область — как у to_static(). Шрифты текста едут вместе со снимком: шрифт из файла встраивается data-URI, шрифт по умолчанию подставляет Web IDE при растеризации.',
      }),
    ], guiWidget),
    typeSpec('Label', [
      ...positioned,
      ...widgetState,
      ...styleable,
      propertySpec('href', STRING, false,
        'Адрес ссылки. Непустой href превращает надпись в кликабельную ссылку: подчёркивание, курсор-рука, открытие в новой вкладке.'),
      ...colorRoles,
      ...fontSized,
      callbackPropertySpec('on_click', [
        callbackSpec([]),
        callbackSpec([guiLabel]),
      ]),
      ...doubleClickableFor(guiLabel),
      ...pointerEventsFor(guiLabel),
      propertySpec('text', STRING),
    ], [], guiWidget),
    typeSpec('Button', [
      ...positioned,
      ...widgetState,
      ...styleable,
      ...colorRoles,
      ...fontSized,
      ...buttonClickable,
      ...pointerEventsFor(guiButton),
      ...focusEventsFor(guiButton),
      ...keyEventsFor(guiButton),
      propertySpec('text', STRING),
    ], [
      functionSpec('click', [], VOID, {
        documentation: 'Нажимает кнопку из кода: срабатывает её on_click — так же, как от щелчка мышью, и sender тот же. Удобно, когда одно действие вызывается и кнопкой, и чем-то ещё: клавишей, таймером, крестиком окна. Выключенная или скрытая кнопка не нажимается — как и для человека. Если on_click не задан, ничего не происходит.',
      }),
    ], guiWidget),
    typeSpec('Frame', [
      ...positioned,
      ...widgetState,
      ...styleable,
      propertySpec('background_color', COLOR),
      propertySpec('border_color', COLOR),
      propertySpec('border_width', INT),
      ...fontSized,
      ...clickableFor(guiFrame),
      ...pointerEventsFor(guiFrame),
      propertySpec('title', STRING),
    ], [
      functionSpec('add_child', [guiChildParameter], VOID, { documentation: 'Кладёт виджет внутрь. Виджет нельзя положить внутрь самого себя или внутрь своего же ребёнка — у такого дерева не было бы конца, и рантайм честно об этом скажет.' }),
    ], guiWidget),
    typeSpec('ImageBox', [
      ...positioned,
      ...widgetState,
      ...styleable,
      ...clickableFor(guiImageBox),
      ...doubleClickableFor(guiImageBox),
      ...pointerEventsFor(guiImageBox),
      propertySpec('resize_mode', STRING, false, "Режим вписывания картинки: 'fit' (вписать целиком), 'fill' (заполнить с обрезкой), 'stretch' (растянуть), 'original' (без масштабирования). Другое значение — ошибка выполнения."),
    ], [
      functionSpec('set_image', [{ name: 'image', type: imageImage }], VOID),
    ], guiWidget),
    typeSpec('Icon', [
      ...positioned,
      ...widgetState,
      ...styleable,
      ...clickableFor(guiIcon),
      ...doubleClickableFor(guiIcon),
      ...pointerEventsFor(guiIcon),
      propertySpec('icon', STRING, false, `Имя значка из набора Klaarheid Icons (того же, что у сайта): например 'play', 'stop', 'sun', 'moon', 'folder', 'file', 'star', 'plus', 'brush'. Значок вписывается в квадрат по меньшей стороне виджета и красится цветом text_color. Другое имя — ошибка выполнения (с подсказкой похожих имён). Все имена со значками — в таблице на этой странице справочника.`),
    ], [], guiWidget),
    typeSpec('LineEdit', [
      ...positioned,
      ...widgetState,
      ...styleable,
      ...changeableFor(guiLineEdit),
      callbackPropertySpec('on_enter_pressed', [callbackSpec([]), callbackSpec([guiLineEdit])],
        'В поле нажали Enter — «ввод закончен, считай». Текст к этому моменту уже в text. После него срабатывает on_editing_finished.'),
      callbackPropertySpec('on_editing_finished', [callbackSpec([]), callbackSpec([guiLineEdit])],
        'Правку закончили: нажали Enter или ушли из поля, изменив текст. В отличие от on_change (каждая буква) срабатывает один раз на правку.'),
      ...focusEventsFor(guiLineEdit),
      ...keyEventsFor(guiLineEdit),
      ...pointerEventsFor(guiLineEdit),
      ...colorRoles,
      ...fontSized,
      propertySpec('text', STRING),
      propertySpec('placeholder', STRING),
      propertySpec('placeholder_color', COLOR, false,
        'Цвет текста-подсказки (placeholder). Не задан — цвет подбирает тема окна.'),
      propertySpec('echo_mode', STRING, false, "Режим отображения ввода: 'normal', 'password' (точки) или 'no_echo' (пусто). Другое значение — ошибка выполнения."),
    ], [], guiWidget),
    typeSpec('TextEdit', [
      ...positioned,
      ...widgetState,
      ...styleable,
      ...changeableFor(guiTextEdit),
      callbackPropertySpec('on_editing_finished', [callbackSpec([]), callbackSpec([guiTextEdit])],
        'Правку закончили: ушли из поля, изменив текст. Enter в многострочном поле — перенос строки, а не конец правки.'),
      ...focusEventsFor(guiTextEdit),
      ...keyEventsFor(guiTextEdit),
      ...pointerEventsFor(guiTextEdit),
      ...colorRoles,
      ...fontSized,
      propertySpec('text', STRING),
      propertySpec('placeholder', STRING),
      propertySpec('placeholder_color', COLOR, false,
        'Цвет текста-подсказки (placeholder). Не задан — цвет подбирает тема окна.'),
    ], [], guiWidget),
    typeSpec('ProgressBar', [
      ...positioned,
      ...widgetState,
      ...styleable,
      propertySpec('value', INT),
      propertySpec('min', INT),
      propertySpec('max', INT),
      propertySpec('text_color', COLOR),
      propertySpec('background_color', COLOR),
      ...pointerEventsFor(guiProgressBar),
      propertySpec('foreground_color', COLOR),
      propertySpec('border_color', COLOR),
      ...fontSized,
      propertySpec('orientation', STRING, false,
        'Ориентация: "horizontal" (по умолчанию) или "vertical". Другое значение — ошибка выполнения.'),
    ], [], guiWidget),
    typeSpec('SpinBox', [
      ...positioned,
      ...widgetState,
      ...styleable,
      ...changeableFor(guiSpinBox),
      ...focusEventsFor(guiSpinBox),
      ...keyEventsFor(guiSpinBox),
      ...pointerEventsFor(guiSpinBox),
      propertySpec('value', INT),
      propertySpec('min', INT),
      propertySpec('max', INT),
      propertySpec('step', INT),
      ...fontSized,
    ], [], guiWidget),
    typeSpec('FloatSpinBox', [
      ...positioned,
      ...widgetState,
      ...styleable,
      ...changeableFor(guiFloatSpinBox),
      ...focusEventsFor(guiFloatSpinBox),
      ...keyEventsFor(guiFloatSpinBox),
      ...pointerEventsFor(guiFloatSpinBox),
      propertySpec('value', FLOAT),
      propertySpec('min', FLOAT),
      propertySpec('max', FLOAT),
      propertySpec('step', FLOAT),
      ...fontSized,
    ], [], guiWidget),
    typeSpec('Slider', [
      ...positioned,
      ...widgetState,
      ...styleable,
      ...changeableFor(guiSlider),
      callbackPropertySpec('on_grab', [callbackSpec([]), callbackSpec([guiSlider])],
        'Маркер ползунка захватили мышью — начали тянуть. Пока тянут, on_change приходит на каждое движение.'),
      callbackPropertySpec('on_release', [callbackSpec([]), callbackSpec([guiSlider])],
        'Маркер отпустили — значение устоялось; тяжёлое действие (пересчитать, перерисовать) лучше делать здесь, а не в on_change. Изменение клавишами on_grab и on_release не даёт.'),
      ...focusEventsFor(guiSlider),
      ...keyEventsFor(guiSlider),
      ...pointerEventsFor(guiSlider),
      propertySpec('value', INT),
      propertySpec('min', INT),
      propertySpec('max', INT),
      propertySpec('step', INT),
      propertySpec('orientation', STRING, false,
        'Ориентация: "horizontal" (по умолчанию) или "vertical". Другое значение — ошибка выполнения.'),
    ], [], guiWidget),
    typeSpec('CheckBox', [
      ...positioned,
      ...widgetState,
      ...styleable,
      ...changeableFor(guiCheckBox),
      ...focusEventsFor(guiCheckBox),
      ...keyEventsFor(guiCheckBox),
      ...pointerEventsFor(guiCheckBox),
      ...fontSized,
      propertySpec('text', STRING),
      propertySpec('is_checked', BOOL),
    ], [], guiWidget),
    typeSpec('RadioButton', [
      ...positioned,
      ...widgetState,
      ...styleable,
      ...changeableFor(guiRadioButton),
      ...focusEventsFor(guiRadioButton),
      ...keyEventsFor(guiRadioButton),
      ...pointerEventsFor(guiRadioButton),
      ...fontSized,
      propertySpec('text', STRING),
      propertySpec('is_selected', BOOL),
      propertySpec('group', STRING),
    ], [], guiWidget),
    typeSpec('ComboBox', [
      ...positioned,
      ...widgetState,
      ...styleable,
      ...changeableFor(guiComboBox),
      ...focusEventsFor(guiComboBox),
      ...keyEventsFor(guiComboBox),
      ...pointerEventsFor(guiComboBox),
      ...fontSized,
      propertySpec('selected_index', INT),
      propertySpec('selected_text', STRING, true, 'Текст выбранного пункта; изменяется через selected_index.'),
    ], [
      functionSpec('add_item', [{ name: 'text', type: STRING }], VOID),
      functionSpec('clear_items', [], VOID),
    ], guiWidget),
    typeSpec('Table', [
      ...positioned,
      ...widgetState,
      ...styleable,
      ...fontSized,
      propertySpec('row_count', INT, true, 'Сколько строк в таблице сейчас.'),
      propertySpec('selected_row', INT, true, 'Номер строки, выбранной кликом (с нуля); -1 — ничего не выбрано.'),
      callbackPropertySpec('on_select', [
        callbackSpec([]),
        callbackSpec([guiTable]),
      ], 'Срабатывает при клике по строке; номер выбранной — в selected_row.'),
      ...doubleClickableFor(guiTable),
      ...focusEventsFor(guiTable),
      ...keyEventsFor(guiTable),
      ...pointerEventsFor(guiTable),
    ], [
      functionSpec('set_columns', [], VOID, {
        variadic: true,
        variadicTypes: [STRING],
        minArguments: 1,
        documentation: 'Задаёт заголовки колонок. Повторный вызов очищает строки и задаёт колонки заново.',
      }),
      functionSpec('add_row', [], VOID, {
        variadic: true,
        variadicTypes: [STRING],
        minArguments: 1,
        documentation: 'Добавляет строку. Значений должно быть ровно столько, сколько колонок; числа переводите через to_string().',
      }),
      functionSpec('set_cell', [
        { name: 'row', type: INT },
        { name: 'column', type: INT },
        { name: 'text', type: STRING },
      ], VOID, {
        documentation: 'Заменяет текст одной ячейки — для «живых» таблиц.',
      }),
      functionSpec('remove_row', [{ name: 'row', type: INT }], VOID, {
        documentation: 'Удаляет строку по номеру (с нуля).',
      }),
      functionSpec('clear', [], VOID, {
        documentation: 'Убирает все строки; колонки остаются.',
      }),
    ], guiWidget),
    typeSpec('BarChart', [
      ...positioned,
      ...widgetState,
      ...styleable,
      ...pointerEventsFor(guiBarChart),
      propertySpec('bar_color', COLOR, false, 'Цвет столбиков — один на всех, чтобы сравнение было честным. Не задан — акцентный цвет темы.'),
      propertySpec('show_values', BOOL, false, 'Печатать ли числа над столбиками (по умолчанию true).'),
      propertySpec('min_value', FLOAT, false, 'Нижняя граница шкалы. Не задана — шкала начинается с нуля.'),
      propertySpec('max_value', FLOAT, false, 'Верхняя граница шкалы. Не задана — шкала подстраивается под максимум.'),
    ], [
      functionSpec('add_value', [
        { name: 'label', type: STRING },
        { name: 'value', type: FLOAT },
      ], VOID, {
        documentation: 'Новый столбик с подписью. Значение не бывает отрицательным.',
      }),
      functionSpec('set_value', [
        { name: 'label', type: STRING },
        { name: 'value', type: FLOAT },
      ], VOID, {
        documentation: 'Обновляет столбик по подписи — для «живых» диаграмм.',
      }),
      functionSpec('clear', [], VOID),
    ], guiWidget),
    typeSpec('LineChart', [
      ...positioned,
      ...widgetState,
      ...styleable,
      ...pointerEventsFor(guiLineChart),
      propertySpec('line_color', COLOR, false, 'Цвет линии. Не задан — акцентный цвет темы.'),
      propertySpec('show_dots', BOOL, false, 'Рисовать ли кружки в точках (по умолчанию true).'),
      propertySpec('min_value', FLOAT, false, 'Нижняя граница шкалы. Для приборов шкалу фиксируют, иначе ось «дышит».'),
      propertySpec('max_value', FLOAT, false, 'Верхняя граница шкалы.'),
      propertySpec('max_points', INT, false, 'Сколько последних точек помнить (бегущая лента); 0 — помнить всё.'),
    ], [
      functionSpec('add_value', [{ name: 'value', type: FLOAT }], VOID, {
        documentation: 'Следующая точка; точки идут по порядку слева направо.',
      }),
      functionSpec('clear', [], VOID),
    ], guiWidget),
    typeSpec('PieChart', [
      ...positioned,
      ...widgetState,
      ...styleable,
      ...pointerEventsFor(guiPieChart),
      propertySpec('show_legend', BOOL, false, 'Показывать ли легенду сбоку (по умолчанию true).'),
      propertySpec('show_percents', BOOL, false, 'Подписывать ли проценты на дольках (по умолчанию true).'),
    ], [
      functionSpec('add_slice', [
        { name: 'label', type: STRING },
        { name: 'value', type: FLOAT },
      ], VOID, {
        documentation: 'Новая долька. Доли пирог считает сам; значение не бывает отрицательным.',
      }),
      functionSpec('set_slice', [
        { name: 'label', type: STRING },
        { name: 'value', type: FLOAT },
      ], VOID, {
        documentation: 'Обновляет дольку по подписи.',
      }),
      functionSpec('clear', [], VOID),
    ], guiWidget),
    typeSpec('TabWidget', [
      ...positioned,
      ...widgetState,
      ...styleable,
      ...changeableFor(guiTabWidget),
      ...clickableFor(guiTabWidget),
      ...pointerEventsFor(guiTabWidget),
      ...fontSized,
      propertySpec('selected_index', INT, false, 'Номер открытой вкладки, начиная с 0. У пустого шкафа -1 — «ничего не выбрано», как у ComboBox; первая add_tab() делает его 0.'),
      propertySpec('selected_title', STRING, true, 'Заголовок открытой вкладки; меняется через selected_index.'),
      propertySpec('tab_count', INT, true, 'Сколько вкладок сейчас создано.'),
    ], [
      functionSpec('add_tab', [
        { name: 'title', type: STRING },
        { name: 'content', type: guiChildParameter.type, acceptedTypes: guiChildParameter.acceptedTypes, acceptedDescription: guiChildParameter.acceptedDescription },
      ], VOID, {
        documentation: 'Добавляет вкладку с заголовком и виджетом-содержимым (обычно gui.Frame с наполнением). Сам шкаф вкладкой себе не подойдёт: виджет внутрь самого себя не кладётся.',
      }),
      functionSpec('clear_tabs', [], VOID, { documentation: 'Удаляет все вкладки вместе с содержимым. После этого tab_count равен нулю, а selected_index — -1: шкаф пуст, открывать нечего. Первая новая вкладка снова делает выбор нулевым.' }),
    ], guiWidget),
    typeSpec('Modal', [
      propertySpec('title', STRING),
      propertySpec('message', STRING),
      propertySpec('confirm_text', STRING),
      propertySpec('cancel_text', STRING),
      callbackPropertySpec('on_confirm', [
        callbackSpec([]),
        callbackSpec([guiModal]),
      ]),
      callbackPropertySpec('on_cancel', [
        callbackSpec([]),
        callbackSpec([guiModal]),
      ]),
    ], [
      functionSpec('show_alert', [], VOID),
      functionSpec('show_confirm', [], VOID),
      functionSpec('show_input', [], VOID),
      functionSpec('get_input_value', [], STRING),
    ]),
    typeSpec('Timer', [
      propertySpec('interval', INT, false, 'Время между срабатываниями в миллисекундах, по умолчанию 1000. Минимум 1 мс. При присваивании нуля или отрицательного значения возникает ошибка выполнения.'),
      propertySpec('running', BOOL, true, 'Идёт ли отсчёт прямо сейчас. Меняется методами start(), stop() и restart().'),
      callbackPropertySpec('on_tick', [
        callbackSpec([]),
        callbackSpec([guiTimer]),
      ]),
    ], [
      functionSpec('start', [], VOID, {
        documentation: 'Запускает таймер. После stop() продолжает отсчёт с места остановки (снятие с паузы).',
      }),
      functionSpec('stop', [], VOID, {
        documentation: 'Ставит таймер на паузу: накопленное время сохраняется до следующего start().',
      }),
      functionSpec('restart', [], VOID, {
        documentation: 'Запускает таймер заново: накопленное время сбрасывается, отсчёт идёт с нуля.',
      }),
    ]),
    typeSpec('KeyboardEvent', [
      propertySpec('ctrl', BOOL, true, 'Зажат ли Ctrl в момент нажатия — для сочетаний вроде Ctrl+S.'),
      propertySpec('shift', BOOL, true, 'Зажат ли Shift.'),
      propertySpec('alt', BOOL, true, 'Зажат ли Alt.'),
      propertySpec('key', STRING, true, 'Имя клавиши строкой. Одиночные символы приходят ЗАГЛАВНЫМИ — "W", "Д"; цифры — тоже строками: "7"; пробел — " ". Служебные клавиши названы словами, как в браузере: "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Enter", "Escape". Сравнивайте с заглавной буквой: pressed_keys.contains("W"), не "w".'),
    ]),
    typeSpec('MouseEvent', [
      propertySpec('x', INT, true, 'Координата от левого верхнего угла холста или виджета, в пикселях.'),
      propertySpec('y', INT, true),
      propertySpec('mouse_button', STRING, true, 'Какую кнопку нажали: "LEFT", "RIGHT", "MIDDLE" (иная — "UNKNOWN").'),
      propertySpec('ctrl', BOOL, true, 'Зажат ли Ctrl в момент события.'),
      propertySpec('shift', BOOL, true, 'Зажат ли Shift.'),
      propertySpec('alt', BOOL, true, 'Зажат ли Alt.'),
    ]),
    typeSpec('MouseScrollEvent', [
      propertySpec('x', INT, true),
      propertySpec('y', INT, true),
      propertySpec('delta', INT, true, 'Направление колеса: 1 — от себя (вверх), -1 — к себе (вниз).'),
      propertySpec('ctrl', BOOL, true, 'Зажат ли Ctrl в момент события.'),
      propertySpec('shift', BOOL, true, 'Зажат ли Shift.'),
      propertySpec('alt', BOOL, true, 'Зажат ли Alt.'),
    ]),
  ]));

  registry.registerModule(moduleSpec('drawable', [], [], [
    typeSpec('Drawable', [], [
      functionSpec('contains', [
        { name: 'x', type: FLOAT },
        { name: 'y', type: FLOAT },
      ], BOOL, {
        documentation: 'Проверяет, находится ли мировая точка внутри объекта. Точка на границе считается находящейся внутри.',
      }),
      functionSpec('collides_with', [{ name: 'other', type: drawableDrawable }], BOOL, {
        documentation: 'Проверяет коллизию с другим drawable-объектом. Касание границ считается коллизией.',
      }),
    ]),
    typeSpec('Rectangle', [
      propertySpec('x', FLOAT),
      propertySpec('y', FLOAT),
      propertySpec('width', INT),
      propertySpec('height', INT),
      ...drawableTransformProperties,
      propertySpec('fill_color', COLOR),
      propertySpec('border_width', INT),
      propertySpec('border_color', COLOR),
    ], [
      drawableMoveMethod,
      ...drawableTransformMethods,
    ], drawableDrawable),
    typeSpec('Circle', [
      propertySpec('x', FLOAT),
      propertySpec('y', FLOAT),
      propertySpec('radius', INT),
      ...drawableTransformProperties,
      propertySpec('fill_color', COLOR),
      propertySpec('border_width', INT),
      propertySpec('border_color', COLOR),
    ], [
      drawableMoveMethod,
      ...drawableTransformMethods,
    ], drawableDrawable),
    typeSpec('Line', [
      propertySpec('x1', FLOAT),
      propertySpec('y1', FLOAT),
      propertySpec('x2', FLOAT),
      propertySpec('y2', FLOAT),
      propertySpec('color', COLOR),
      propertySpec('thickness', INT),
    ], [
      drawableMoveMethod,
    ], drawableDrawable),
    typeSpec('Sprite', [
      propertySpec('x', FLOAT),
      propertySpec('y', FLOAT),
      ...drawableTransformProperties,
    ], [
      functionSpec('set_image', [{ name: 'image', type: imageImage }], VOID),
      functionSpec('set_scale', [{ name: 'x', type: FLOAT }, { name: 'y', type: FLOAT }], VOID),
      drawableMoveMethod,
      ...drawableTransformMethods,
    ], drawableDrawable),
    typeSpec('Text', [
      propertySpec('font', fontsFont),
      propertySpec('text', STRING),
      propertySpec('x', FLOAT),
      propertySpec('y', FLOAT),
      ...drawableTransformProperties,
      propertySpec('font_size', INT),
      propertySpec('text_color', COLOR),
    ], [
      functionSpec('get_width', [], FLOAT, {
        documentation: 'Возвращает точную ширину однострочного текста по метрикам назначенного шрифта.',
      }),
      functionSpec('get_height', [], FLOAT, {
        documentation: 'Возвращает высоту области текста, равную текущему font_size.',
      }),
      drawableMoveMethod,
      ...drawableTransformMethods,
    ], drawableDrawable),
  ]));

  registry.registerModule(moduleSpec('colors', [
    functionSpec('RGB', [
      { name: 'red', type: INT },
      { name: 'green', type: INT },
      { name: 'blue', type: INT },
    ], COLOR, {
      documentation: 'Создаёт непрозрачный цвет из каналов RGB в диапазоне от 0 до 255.',
    }),
    functionSpec('RGBA', [
      { name: 'red', type: INT },
      { name: 'green', type: INT },
      { name: 'blue', type: INT },
      { name: 'alpha', type: FLOAT },
    ], COLOR, {
      documentation: 'Создаёт цвет из каналов RGB и alpha; alpha принимает значения от 0.0 до 1.0.',
    }),
    functionSpec('HEX', [
      { name: 'value', type: STRING },
    ], COLOR, {
      documentation: 'Создаёт цвет из строки #RRGGBB или #RRGGBBAA.',
    }),
    functionSpec('HSL', [
      { name: 'hue', type: INT },
      { name: 'saturation', type: INT },
      { name: 'lightness', type: INT },
    ], COLOR, {
      documentation: 'Создаёт цвет по тону, насыщенности и светлоте; насыщенность и светлота задаются в процентах.',
    }),
  ], [
    { name: 'BLACK', type: COLOR },
    { name: 'WHITE', type: COLOR },
    { name: 'RED', type: COLOR },
    { name: 'GREEN', type: COLOR },
    { name: 'BLUE', type: COLOR },
    { name: 'YELLOW', type: COLOR },
    { name: 'CYAN', type: COLOR },
    { name: 'MAGENTA', type: COLOR },
    { name: 'GRAY', type: COLOR },
    { name: 'LIGHT_GRAY', type: COLOR },
    { name: 'DARK_RED', type: COLOR },
    { name: 'DARK_GREEN', type: COLOR },
    { name: 'DARK_BLUE', type: COLOR },
    { name: 'OLIVE', type: COLOR },
    { name: 'TEAL', type: COLOR },
    { name: 'PURPLE', type: COLOR },
    { name: 'TRANSPARENT', type: COLOR },
  ], [Object.assign(typeSpec('Color', [
    propertySpec('red', INT, true, 'Красный канал от 0 до 255.'),
    propertySpec('green', INT, true, 'Зелёный канал от 0 до 255.'),
    propertySpec('blue', INT, true, 'Синий канал от 0 до 255.'),
    propertySpec('alpha', FLOAT, true, 'Альфа-канал от 0.0 до 1.0.'),
  ], [
    functionSpec('with_red', [{ name: 'value', type: INT }], COLOR, {
      documentation: 'Возвращает новый цвет с изменённым красным каналом.',
    }),
    functionSpec('with_green', [{ name: 'value', type: INT }], COLOR, {
      documentation: 'Возвращает новый цвет с изменённым зелёным каналом.',
    }),
    functionSpec('with_blue', [{ name: 'value', type: INT }], COLOR, {
      documentation: 'Возвращает новый цвет с изменённым синим каналом.',
    }),
    functionSpec('with_alpha', [{ name: 'value', type: FLOAT }], COLOR, {
      documentation: 'Возвращает новый цвет с изменённым альфа-каналом.',
    }),
    functionSpec('with_rgb', [
      { name: 'red', type: INT },
      { name: 'green', type: INT },
      { name: 'blue', type: INT },
    ], COLOR, {
      documentation: 'Возвращает новый цвет с указанными RGB-каналами и прежним alpha.',
    }),
    functionSpec('with_rgba', [
      { name: 'red', type: INT },
      { name: 'green', type: INT },
      { name: 'blue', type: INT },
      { name: 'alpha', type: FLOAT },
    ], COLOR, {
      documentation: 'Возвращает новый цвет с указанными RGBA-каналами.',
    }),
  ]), {
    // Дефолт значения-цвета в кодогене: прозрачный, а не пустой объект.
    codegenDefault: '$rt.modules.colors.TRANSPARENT',
  })]));

  const typesNumericTypeNames = [
    'int8', 'uint8', 'int16', 'uint16', 'int32',
    'uint32', 'int64', 'uint64', 'float32', 'float64',
  ] as const;
  const typesNumericTypeSpecs = typesNumericTypeNames.map((name) => {
    const ownType = qualified('types', name);
    const maskName = name.endsWith('8')
      ? 'uint8'
      : name.endsWith('16')
        ? 'uint16'
        : name.endsWith('32')
          ? 'uint32'
          : 'uint64';
    const maskType = qualified('types', maskName);
    return typeSpec(name, [], [
      functionSpec('to_bin', [], STRING, {
        documentation: 'Возвращает полное двоичное представление фиксированной ширины. Для float используется сырое IEEE-представление.',
      }),
      functionSpec('to_hex', [], STRING, {
        documentation: 'Возвращает шестнадцатеричное представление всех битов типа в верхнем регистре.',
      }),
      functionSpec('shift_left', [{ name: 'bits', type: INT }], ownType, {
        documentation: 'Сдвигает биты влево, отбрасывая вышедшие за границу типа биты и заполняя освободившиеся позиции нулями. Отрицательное количество сдвигает вправо.',
      }),
      functionSpec('shift_right', [{ name: 'bits', type: INT }], ownType, {
        documentation: 'Логически сдвигает биты вправо без сохранения знака и заполняет освободившиеся позиции нулями. Отрицательное количество сдвигает влево.',
      }),
      functionSpec('bit_and', [{ name: 'mask', type: maskType, exactType: true }], ownType, {
        documentation: `Оставляет биты, установленные и в значении, и в маске ${maskName}.`,
      }),
      functionSpec('bit_or', [{ name: 'mask', type: maskType, exactType: true }], ownType, {
        documentation: `Устанавливает биты, присутствующие в значении или маске ${maskName}.`,
      }),
      functionSpec('bit_xor', [{ name: 'mask', type: maskType, exactType: true }], ownType, {
        documentation: `Переключает биты, установленные в маске ${maskName}.`,
      }),
      functionSpec('bit_not', [], ownType, {
        documentation: 'Инвертирует все биты ячейки фиксированной ширины.',
      }),
    ]);
  });
  registry.registerModule(moduleSpec('types', [
    functionSpec('from_bin', [
      { name: 'bits', type: STRING },
      { name: 'type_name', type: STRING },
    ], ANY_TYPE, {
      documentation: 'Создаёт указанный types-тип из строки нулей и единиц фиксированной ширины.',
    }),
    functionSpec('from_hex', [
      { name: 'hex', type: STRING },
      { name: 'type_name', type: STRING },
    ], ANY_TYPE, {
      documentation: 'Создаёт указанный types-тип из строки шестнадцатеричных цифр.',
    }),
  ], [
    { name: 'INT8_MIN', type: INT, documentation: 'Минимум int8: -128.' },
    { name: 'INT8_MAX', type: INT, documentation: 'Максимум int8: 127.' },
    { name: 'UINT8_MAX', type: INT, documentation: 'Максимум uint8: 255.' },
    { name: 'INT16_MIN', type: INT, documentation: 'Минимум int16: -32768.' },
    { name: 'INT16_MAX', type: INT, documentation: 'Максимум int16: 32767.' },
    { name: 'UINT16_MAX', type: INT, documentation: 'Максимум uint16: 65535.' },
    { name: 'INT32_MIN', type: INT, documentation: 'Минимум int32: -2147483648.' },
    { name: 'INT32_MAX', type: INT, documentation: 'Максимум int32: 2147483647.' },
    { name: 'UINT32_MAX', type: INT, documentation: 'Максимум uint32: 4294967295.' },
    { name: 'INT64_MIN', type: INT, documentation: 'Минимум int64: -9223372036854775808.' },
    { name: 'INT64_MAX', type: INT, documentation: 'Максимум int64: 9223372036854775807.' },
    { name: 'UINT64_MAX', type: INT, documentation: 'Максимум uint64: 18446744073709551615.' },
  ], typesNumericTypeSpecs));

  registry.registerGlobalFunction(functionSpec('div', [
    { name: 'left', type: INT },
    { name: 'right', type: INT },
  ], INT, {
    codegen: { target: 'core.div', shape: 'args-context' },
    documentation: 'Целочисленное деление с округлением ВНИЗ: div(7, 2) = 3, div(-7, 2) = -4 (как // в Python, а не как / в C++). Вместе с mod() всегда держит равенство a == div(a, b) * b + mod(a, b). Деление на ноль — ошибка выполнения.',
  }));
  registry.registerGlobalFunction(functionSpec('mod', [
    { name: 'left', type: INT },
    { name: 'right', type: INT },
  ], INT, {
    codegen: { target: 'core.mod', shape: 'args-context' },
    documentation: 'Остаток от деления; знак остатка — как у ДЕЛИТЕЛЯ: mod(7, 2) = 1, mod(-7, 2) = 1, mod(-3, 360) = 357, mod(7, -2) = -1 (как % в Python, а не как % в C++). При положительном делителе остаток никогда не отрицателен: mod(n, 2) == 1 верно и для отрицательных нечётных, mod(i - 1, count) заворачивает индекс по кругу. Цифры отрицательного числа берите у math.abs(n): mod(-123, 10) = 7. Деление на ноль — ошибка выполнения.',
  }));
  registry.registerGlobalFunction(functionSpec('type_name', [
    { name: 'value', type: ANY_TYPE },
  ], STRING, {
    documentation: 'Имя типа значения строкой, в той же записи, что в сообщениях компилятора: для значений — статический тип («int», «string», «array<int, 3>»), для объектов — актуальный класс, даже если на него смотрят через переменную базового типа («Cat», «zoo.Lion», «gui.Button»). Пригодится в контракте equals: сравните type_name(this) и type_name(other), чтобы тёзка другого класса не сошёл за своего.',
  }));
  registry.registerGlobalFunction(functionSpec('to_int', [
    {
      name: 'value',
      type: ANY_TYPE,
      acceptedTypes: [STRING, FLOAT, INT],
      acceptedDescription: 'string or numeric value',
    },
  ], INT, { codegen: { target: 'core.to_int', shape: 'args-context' } }));
  registry.registerGlobalFunction(functionSpec('to_float', [
    {
      name: 'value',
      type: ANY_TYPE,
      acceptedTypes: [STRING, FLOAT, INT],
      acceptedDescription: 'string or numeric value',
    },
  ], FLOAT, { codegen: { target: 'core.to_float', shape: 'args-context' } }));
  registry.registerGlobalFunction(functionSpec('to_string', [
    { name: 'value', type: ANY_TYPE },
  ], STRING, {
    printsValues: true,
    codegen: { target: 'core.to_string', shape: 'args' },
    documentation: 'Преобразует значение в строку. Объект класса — только с публичным contract string function to_string(). Библиотечные объекты (gui-виджеты, шрифты, фигуры, файловые потоки) текстового вида не имеют — компилятор откажет и посоветует напечатать какое-нибудь их свойство; значения библиотеки (ячейки types, colors.Color, time.stamp, json.Value, а также холст, таблица, диаграммы, черепаха, сервер и ответ http) печатаются как есть.',
  }));

  // Агрегатные функции массивов. Точные типы результата выводит семантика
  // (максимум/минимум/сумма повторяют тип элементов); записи в реестре питают
  // автодополнение, hover и справочник.
  const numericArrayParameter: ParameterSpec = {
    name: 'values',
    type: ANY_TYPE,
    acceptedTypes: [arrayType(ANY_TYPE, null, true)],
    acceptedDescription: 'numeric array',
  };
  registry.registerGlobalFunction(functionSpec('max', [numericArrayParameter], ANY_TYPE, {
    returnTypeRule: 'numeric-array-aggregate',
    codegen: { target: 'array.max', shape: 'args-context' },
    documentation: 'Наибольший элемент числового массива. Тип результата повторяет тип элементов.',
  }));
  registry.registerGlobalFunction(functionSpec('min', [numericArrayParameter], ANY_TYPE, {
    returnTypeRule: 'numeric-array-aggregate',
    codegen: { target: 'array.min', shape: 'args-context' },
    documentation: 'Наименьший элемент числового массива. Тип результата повторяет тип элементов.',
  }));
  registry.registerGlobalFunction(functionSpec('sum', [numericArrayParameter], ANY_TYPE, {
    returnTypeRule: 'numeric-array-aggregate',
    codegen: { target: 'array.sum', shape: 'args-context' },
    documentation: 'Сумма элементов массива. Для чисел тип результата повторяет тип элементов; для math.Complex — комплексная сумма; для объектов класса с контрактом plus — их сумма через plus, начиная с первого элемента. Пустой массив — ошибка выполнения.',
  }));
  registry.registerGlobalFunction(functionSpec('avg', [numericArrayParameter], FLOAT, {
    returnTypeRule: 'numeric-array-aggregate',
    codegen: { target: 'array.avg', shape: 'args-context' },
    documentation: 'Среднее арифметическое элементов массива: для чисел — float, для math.Complex — комплексное.',
  }));

  return registry;
}

function moduleSpec(
  name: string,
  functions: readonly FunctionSpec[],
  constants: readonly ConstantSpec[] = [],
  types: readonly TypeSpec[] = [],
): ModuleSpec {
  return {
    name,
    functions: new Map(functions.map((fn) => [fn.name, fn])),
    constants: new Map(constants.map((constant) => [constant.name, constant])),
    types: new Map(types.map((type) => [type.name, type])),
  };
}

function functionSpec(
  name: string,
  parameters: readonly ParameterSpec[],
  returnType: TypeRef,
  extras: Omit<FunctionSpec, 'name' | 'parameters' | 'returnType'> = {},
): FunctionSpec {
  return {
    name,
    parameters,
    returnType,
    ...extras,
  };
}

function signatureDetail(fn: FunctionSpec): string {
  const minArguments = fn.minArguments ?? fn.parameters.length;
  const params = fn.parameters.map((param, index) => {
    const text = `${param.name}: ${typeName(param.type)}`;
    if (param.defaultValue !== undefined) return `${text} = ${param.defaultValue}`;
    return index >= minArguments ? `[${text}]` : text;
  });
  const suffix = fn.variadic ? (params.length > 0 ? ', ...values' : '...values') : '';
  return `${fn.name}(${params.join(', ')}${suffix}): ${typeName(fn.returnType)}`;
}

function typeName(type: TypeRef): string {
  return typeToString(type);
}

function propertySpec(
  name: string,
  type: TypeRef,
  readonly = false,
  documentation?: string,
  callbacks?: readonly CallbackSpec[],
): PropertySpec {
  return { name, type, readonly, documentation, callbacks };
}

function callbackPropertySpec(
  name: string,
  callbacks: readonly CallbackSpec[],
  documentation?: string,
): PropertySpec {
  return propertySpec(name, ANY_TYPE, false, documentation, callbacks);
}

function callbackSpec(parameters: readonly TypeRef[], returnType: TypeRef = VOID): CallbackSpec {
  return { parameters, returnType };
}

function typeSpec(
  name: string,
  properties: readonly PropertySpec[] = [],
  methods: readonly FunctionSpec[] = [],
  baseType?: QualifiedType,
  acceptsNull = false,
): TypeSpec {
  return {
    name,
    baseType,
    acceptsNull,
    properties: new Map(properties.map((property) => [property.name, property])),
    methods: new Map(methods.map((method) => [method.name, method])),
  };
}

function qualifiedTypeKey(type: QualifiedType): string {
  return `${type.moduleName}.${type.name}`;
}
