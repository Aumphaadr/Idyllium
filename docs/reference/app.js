(() => {
  const KEYWORDS = new Set([
    'use', 'if', 'else', 'while', 'do', 'for', 'break', 'continue', 'return', 'try', 'catch', 'finally', 'const',
    'function', 'class', 'extends', 'this', 'constructor', 'event', 'contract',
    'public', 'private', 'static', 'parent', 'and', 'or', 'xor',
    'not', 'true', 'false', 'null',
  ]);

  const TYPES = new Set([
    'int', 'float', 'string', 'char', 'bool', 'void', 'array', 'dyn_array', 'set',
  ]);

  const QUALIFIED_TYPES = new Set([
    'Animation', 'Array', 'Color', 'Database', 'Drawable', 'Font', 'Image', 'Music', 'Object', 'Result',
    'Sound', 'Statement', 'Static', 'Value',
    'Circle', 'Line', 'Rectangle', 'Sprite', 'Text',
    'istream', 'ostream', 'stream', 'stamp',
    'Window', 'Widget', 'Button', 'Label', 'SpinBox', 'FloatSpinBox',
    'LineEdit', 'CheckBox', 'ProgressBar', 'TextEdit', 'ComboBox', 'Slider',
    'Frame', 'Timer', 'Modal', 'RadioButton', 'ImageBox', 'Icon', 'Canvas',
    'KeyboardEvent', 'MouseEvent', 'MouseScrollEvent',
    'int8', 'int16', 'int32', 'int64', 'uint8', 'uint16', 'uint32', 'uint64', 'float32', 'float64',
  ]);

  const state = {
    api: null,
    modules: new Map(),
    languagePages: new Map(),
    searchEntries: [],
    query: '',
  };

  const els = {};

  // Корень справочника (…/reference/). Испечённые страницы несут <base>,
  // поэтому document.baseURI указывает сюда с любой глубины. Маршрут — это
  // путь (/reference/gui/Window), а член типа — настоящий фрагмент (#close).
  const ROOT_PATH = new URL('.', document.baseURI).pathname;

  function routeUrl(...parts) {
    return ROOT_PATH + parts.map(encodePart).join('/');
  }

  function typeUrl(moduleName, typeName) {
    return routeUrl(moduleName, typeName);
  }

  function requestedMemberFromHash() {
    const raw = location.hash.replace(/^#/u, '');
    // Старые адреса вида #/module/… обрабатывает редирект, а не подсветка.
    if (!raw || raw.startsWith('/')) return undefined;
    return decodeURIComponent(raw);
  }

  document.addEventListener('DOMContentLoaded', init);

  async function init() {
    els.body = document.body;
    els.nav = document.getElementById('reference-nav');
    els.search = document.getElementById('reference-search');
    els.view = document.getElementById('reference-view');
    els.main = document.getElementById('reference-main');
    els.menuToggle = document.getElementById('menu-toggle');
    els.version = document.getElementById('version');

    // Тема — общий модуль сайта assets/site-theme.js: html[data-theme], кнопка #theme-toggle, хранение.
    bindShellEvents();

    try {
      state.api = await fetchJson('api.json');
      state.modules = new Map(state.api.modules.map((module) => [module.name, module]));
      state.languagePages = new Map(state.api.language.map((page) => [page.id, page]));
      state.searchEntries = buildSearchEntries(state.api);
      els.version.textContent = `v${state.api.languageVersion}`;
      // Сохранённые адреса эпохи решётки живут вечно: тихий переезд на чистый
      // путь. Карта нужна уже загруженной — тип и функцию различает api.json.
      if (redirectLegacyHashRoute()) return;
      renderNavigation();
      renderRoute();
    } catch (error) {
      renderFatalError(error);
    }

    window.addEventListener('popstate', renderRoute);
    // Смена фрагмента (клик по члену на той же странице) — тоже перерисовка:
    // нужный член получает подсветку и прокрутку.
    window.addEventListener('hashchange', renderRoute);
  }

  function redirectLegacyHashRoute() {
    if (!location.hash.startsWith('#/')) return false;
    const parts = decodeURIComponent(location.hash.slice(2)).split('/').filter(Boolean);

    let target = ROOT_PATH;
    if (parts.length > 0) {
      if (parts[0] === 'general' || parts[0] === 'language') {
        target = routeUrl(parts[0], parts[1] ?? '');
      } else if (parts[0] === 'globals') {
        target = routeUrl('globals') + (parts[1] ? `#${encodePart(parts[1])}` : '');
      } else {
        const module = state.modules.get(parts[0]);
        const isType = module?.types.some((type) => type.name === parts[1]) === true;
        if (parts.length >= 3 || (parts.length === 2 && isType)) {
          target = typeUrl(parts[0], parts[1]) + (parts[2] ? `#${encodePart(parts[2])}` : '');
        } else if (parts.length === 2) {
          target = routeUrl(parts[0]) + `#${encodePart(parts[1])}`;
        } else {
          target = routeUrl(parts[0]);
        }
      }
    }

    location.replace(target);
    return true;
  }

  // Переход по внутренней ссылке без перезагрузки страницы. Модифицированные
  // клики (Ctrl, средняя кнопка) не трогаем. Смену одного лишь фрагмента на
  // той же странице оставляем браузеру — hashchange перерисует сам.
  function interceptRouteNavigation(event, link) {
    if (event.defaultPrevented || event.button !== 0) return false;
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return false;

    const url = new URL(link.href, location.href);
    if (url.origin !== location.origin || !url.pathname.startsWith(ROOT_PATH)) return false;
    if (url.pathname === location.pathname && url.hash) return false;

    event.preventDefault();
    history.pushState(null, '', `${url.pathname}${url.hash}`);
    renderRoute();
    return true;
  }

  function bindShellEvents() {
    els.menuToggle.addEventListener('click', () => {
      document.body.classList.toggle('sidebar-open');
    });

    // Крестик очистки — значок «x» из набора; виден, пока в поле что-то есть.
    els.searchClear = document.getElementById('reference-search-clear');
    if (els.searchClear && window.IdylliumIcons) els.searchClear.innerHTML = window.IdylliumIcons.svg('x', { size: 14 });
    const syncSearchClear = () => { if (els.searchClear) els.searchClear.hidden = els.search.value === ''; };
    els.search.addEventListener('input', () => {
      state.query = els.search.value.trim().toLocaleLowerCase('ru');
      syncSearchClear();
      renderNavigation();
    });
    if (els.searchClear) {
      els.searchClear.addEventListener('click', () => {
        els.search.value = '';
        els.search.dispatchEvent(new Event('input', { bubbles: true }));
        els.search.focus();
      });
    }
    syncSearchClear();

    els.nav.addEventListener('click', (event) => {
      if (event.target.closest('a')) document.body.classList.remove('sidebar-open');
    });

    document.addEventListener('click', (event) => {
      const copyButton = event.target.closest('[data-copy]');
      if (copyButton) {
        void copyText(copyButton, copyButton.dataset.copy || '');
        return;
      }

      const link = event.target.closest('a[href]');
      if (link && interceptRouteNavigation(event, link)) return;

      if (
        document.body.classList.contains('sidebar-open')
        && !event.target.closest('#reference-sidebar')
        && !event.target.closest('#menu-toggle')
      ) {
        document.body.classList.remove('sidebar-open');
      }
    });
  }

  function renderNavigation() {
    if (!state.api) return;
    const route = routeParts();

    if (state.query) {
      const matches = state.searchEntries
        .filter((entry) => entry.searchText.includes(state.query))
        .slice(0, 80);
      els.nav.innerHTML = matches.length === 0
        ? '<div class="ui-empty search-empty">Ничего не найдено</div>'
        : `<div class="ui-nav-heading nav-heading">Результаты</div>${matches.map((entry) => `
            <a class="ui-nav-link nav-link" href="${entry.href}">
              <span class="nav-symbol-kind">${escapeHtml(entry.kind)}</span>
              <span class="nav-symbol-name">${escapeHtml(entry.label)}</span>
            </a>
          `).join('')}`;
      return;
    }

    const moduleLinks = state.api.modules.map((module) => {
      const moduleActive = route[0] === module.name;
      const types = module.types.map((type) => {
        const active = moduleActive && route[1] === type.name;
        return `<a class="ui-nav-link nav-link nav-type ${active ? 'active' : ''}" href="${typeUrl(module.name, type.name)}">${escapeHtml(type.name)}</a>`;
      }).join('');
      return `
        <a class="ui-nav-link nav-link nav-module ${moduleActive && route.length === 1 ? 'active' : ''}" href="${routeUrl(module.name)}">
          <span>${escapeHtml(module.name)}</span>
        </a>
        ${types}
      `;
    }).join('');

    els.nav.innerHTML = `
      <div class="ui-nav-heading nav-heading">Общее</div>
      <a class="ui-nav-link nav-link ${route.length === 0 ? 'active' : ''}" href="${ROOT_PATH}">Обзор</a>
      ${(state.api.general || []).map((page) => `
        <a class="ui-nav-link nav-link nav-language ${route[0] === 'general' && route[1] === page.id ? 'active' : ''}" href="${routeUrl('general', page.id)}">${escapeHtml(page.title)}</a>
      `).join('')}
      <div class="ui-nav-heading nav-heading">Язык</div>
      ${state.api.language.map((page) => `
        <a class="ui-nav-link nav-link nav-language ${route[0] === 'language' && route[1] === page.id ? 'active' : ''}" href="${routeUrl('language', page.id)}">${escapeHtml(page.title)}</a>
      `).join('')}
      <a class="ui-nav-link nav-link nav-language ${route[0] === 'globals' ? 'active' : ''}" href="${routeUrl('globals')}">Встроенные функции</a>
      <div class="ui-nav-heading nav-heading">Библиотеки</div>
      ${moduleLinks}
    `;
  }

  function renderRoute() {
    if (!state.api) return;
    const parts = routeParts();
    let title = 'Документация';

    if (parts.length === 0) {
      renderOverview();
    } else if (parts[0] === 'general') {
      const page = (state.api.general || []).find((item) => item.id === parts[1]);
      if (page) {
        renderLanguagePage(page, 'Общее');
        title = page.title;
      } else {
        renderNotFound(parts.join('.'));
      }
    } else if (parts[0] === 'language') {
      const page = state.languagePages.get(parts[1]);
      if (page) {
        renderLanguagePage(page);
        title = page.title;
      } else {
        renderNotFound(parts.join('.'));
      }
    } else if (parts[0] === 'globals') {
      renderGlobals(requestedMemberFromHash());
      title = 'Встроенные функции';
    } else {
      const module = state.modules.get(parts[0]);
      if (!module) {
        renderNotFound(parts.join('.'));
      } else {
        const type = module.types.find((item) => item.name === parts[1]);
        if (type) {
          renderType(module, type, requestedMemberFromHash());
          title = type.qualifiedName;
        } else if (parts.length > 1) {
          renderNotFound(parts.join('.'));
        } else {
          renderModule(module, requestedMemberFromHash());
          title = module.name;
        }
      }
    }

    document.title = `${title} - Idyllium`;
    renderNavigation();
    els.main.focus({ preventScroll: true });
    window.scrollTo({ top: 0, behavior: 'auto' });
    revealRequestedMember(parts);
  }

  function renderOverview() {
    const api = state.api;
    const programPage = state.languagePages.get('program');
    const firstProgram = programPage?.sections.find((section) => section.code);
    const typeCount = api.modules.reduce((sum, module) => sum + module.types.length, 0);
    const memberCount = api.modules.reduce((sum, module) => (
      sum
      + module.functions.length
      + module.constants.length
      + module.types.reduce((typeSum, type) => typeSum + type.properties.length + type.methods.length, 0)
    ), api.globals.length);

    els.view.innerHTML = `
      <div class="breadcrumbs"><span>Idyllium</span><span>/</span><span>Документация</span></div>
      <header class="api-header">
        <div class="api-header-row">
          <h1>Документация Idyllium</h1>
          <span class="ui-badge ui-badge--sm kind-badge module">API v${escapeHtml(api.languageVersion)}</span>
        </div>
        <p class="api-description">${escapeHtml(api.overview)}</p>
      </header>

      <section class="api-section">
        <h2>Структура файла Idyllium</h2>
        <p class="api-section-intro">Минимальная программа подключает нужную библиотеку и начинает выполнение с <code>main()</code>.</p>
        ${firstProgram?.code ? codeSample(firstProgram.code, firstProgram.language) : ''}
        <p class="section-link"><a href="${routeUrl('language', 'program')}">Подробнее о структуре программы</a></p>
      </section>

      <section class="api-section">
        <h2>Основы языка</h2>
        <div class="language-list">
          ${api.language.map((page) => `
            <a class="language-row" href="${routeUrl('language', page.id)}">
              <strong>${escapeHtml(page.title)}</strong>
              <span>${escapeHtml(page.description)}</span>
            </a>
          `).join('')}
        </div>
      </section>

      <section class="api-section">
        <h2>Состав справочника</h2>
        <div class="summary-list">
          ${summaryItem(api.modules.length, 'библиотек')}
          ${summaryItem(typeCount, 'библиотечных типов')}
          ${summaryItem(memberCount, 'функций и членов')}
        </div>
      </section>

      <section class="api-section">
        <h2>Библиотеки</h2>
        <div class="module-list">
          ${api.modules.map((module) => `
            <a class="module-row" href="${routeUrl(module.name)}">
              <code>use ${escapeHtml(module.name)};</code>
              <span><strong>${escapeHtml(module.title)}</strong><br>${escapeHtml(module.description)}</span>
            </a>
          `).join('')}
        </div>
      </section>

      <section class="api-section">
        <h2>Как пользоваться</h2>
        <p class="api-section-intro">
          Ищите библиотеку, тип, функцию, свойство или метод через поле слева.
          Для последовательного изучения языка используйте Учебник.
        </p>
      </section>
    `;
  }

  /** Таблица раздела: первая колонка — имя (кодом), остальные — текст. Для перечней вроде словаря IdySS:
   *  подсветка Idyllium такому списку не подходит, а своя подсветка ради одного блока не нужна. */
  function tableHtml(table) {
    const head = (table.head || []).map((cell) => `<th>${escapeHtml(cell)}</th>`).join('');
    const rows = (table.rows || []).map((row) => `<tr>${row.map((cell, index) => (index === 0 ? `<td><code>${escapeHtml(cell)}</code></td>` : `<td>${escapeHtml(cell)}</td>`)).join('')}</tr>`).join('');
    return `<div class="api-table-wrap"><table class="api-table">${head ? `<thead><tr>${head}</tr></thead>` : ''}<tbody>${rows}</tbody></table></div>`;
  }

  function renderLanguagePage(page, sectionLabel = 'Язык') {
    els.view.innerHTML = `
      ${breadcrumbs([{ label: 'Документация', href: ROOT_PATH }, { label: sectionLabel }, { label: page.title }])}
      <header class="api-header">
        <div class="api-header-row">
          <h1>${escapeHtml(page.title)}</h1>
          <span class="ui-badge ui-badge--sm kind-badge">${escapeHtml(sectionLabel === 'Язык' ? 'язык' : 'общее')}</span>
        </div>
        <p class="api-description">${inlineCodeHtml(page.description)}</p>
      </header>
      ${page.sections.map((section) => `
        <section class="api-section">
          <h2>${escapeHtml(section.title)}</h2>
          ${section.description ? `<p class="api-section-intro">${inlineCodeHtml(section.description)}</p>` : ''}
          ${section.notes?.length ? `<ul class="notes-list">${section.notes.map((note) => `<li>${inlineCodeHtml(note)}</li>`).join('')}</ul>` : ''}
          ${section.table ? tableHtml(section.table) : ''}
          ${section.code ? codeSample(section.code, section.language) : ''}
          ${section.link ? `<p class="section-link"><a href="${routeUrl('language', section.link.page)}">${escapeHtml(section.link.label)}</a></p>` : ''}
        </section>
      `).join('')}
    `;
  }

  function renderGlobals(requestedMember) {
    const globals = state.api.globals;
    els.view.innerHTML = `
      ${breadcrumbs([{ label: 'Документация', href: ROOT_PATH }, { label: 'Встроенные функции' }])}
      <header class="api-header">
        <div class="api-header-row">
          <h1>Встроенные функции</h1>
          <span class="ui-badge ui-badge--sm kind-badge">язык</span>
        </div>
        <p class="api-description">Эти функции доступны без директивы <code>use</code>.</p>
      </header>
      <section class="api-section">
        <h2>Функции</h2>
        <div class="member-list">
          ${globals.map((fn) => renderCallable(fn, 'function', '', requestedMember)).join('')}
        </div>
      </section>
    `;
  }

  function renderModule(module, requestedMember) {
    els.view.innerHTML = `
      ${breadcrumbs([{ label: 'Документация', href: ROOT_PATH }, { label: module.name }])}
      <header class="api-header">
        <div class="api-header-row">
          <h1 class="api-qualified-name">${escapeHtml(module.name)}</h1>
          <span class="ui-badge ui-badge--sm kind-badge module">библиотека</span>
        </div>
        <p class="api-description">${inlineCodeHtml(module.description)}</p>
      </header>

      <section class="api-section">
        <h2>Подключение</h2>
        ${codeSample(`use ${module.name};`)}
      </section>

      ${renderNotes(module.notes)}
      ${renderExample(module.example)}
      ${renderFullExamples(module.fullExamples)}

      <section class="api-section">
        <h2>Состав библиотеки</h2>
        <div class="summary-list">
          ${summaryItem(module.types.length, 'типов')}
          ${summaryItem(module.functions.length, 'функций')}
          ${summaryItem(module.constants.length, 'констант')}
        </div>
      </section>

      ${renderModuleTypes(module)}
      ${renderModuleFunctions(module, requestedMember)}
      ${renderConstants(module, requestedMember)}
    `;
  }

  function renderModuleTypes(module) {
    if (module.types.length === 0) return '';
    return `
      <section class="api-section">
        <h2>Типы</h2>
        <div class="type-list">
          ${module.types.map((type) => `
            <a class="type-row" href="${typeUrl(module.name, type.name)}">
              <code>${escapeHtml(type.qualifiedName)}</code>
              <span>${inlineCodeHtml(type.description || 'Библиотечный тип Idyllium.')}</span>
            </a>
          `).join('')}
        </div>
      </section>
    `;
  }

  function renderModuleFunctions(module, requestedMember) {
    if (module.functions.length === 0) return '';
    return `
      <section class="api-section">
        <h2>Функции</h2>
        <div class="member-list">
          ${module.functions.map((fn) => renderCallable(fn, 'function', module.name, requestedMember)).join('')}
        </div>
      </section>
    `;
  }

  function renderConstants(module, requestedMember) {
    if (module.constants.length === 0) return '';
    return `
      <section class="api-section">
        <h2>Константы</h2>
        <div class="member-list">
          ${module.constants.map((constant) => renderConstant(constant, requestedMember)).join('')}
        </div>
      </section>
    `;
  }

  function renderType(module, type, requestedMember) {
    const properties = collectProperties(type);
    const methods = collectMethods(type);
    const baseLink = type.baseType
      ? `<p class="extends-line">Наследует: <a href="${ROOT_PATH}${typeRoute(type.baseType)}">${escapeHtml(type.baseType)}</a></p>`
      : '';

    els.view.innerHTML = `
      ${breadcrumbs([
        { label: 'Документация', href: ROOT_PATH },
        { label: module.name, href: routeUrl(module.name) },
        { label: type.name },
      ])}
      <header class="api-header">
        <div class="api-header-row">
          <h1 class="api-qualified-name">${escapeHtml(type.qualifiedName)}</h1>
          <span class="ui-badge ui-badge--sm kind-badge type">тип</span>
        </div>
        <p class="api-description">${inlineCodeHtml(type.description || 'Библиотечный тип Idyllium.')}</p>
        ${baseLink}
      </header>

      <section class="api-section">
        <h2>Объявление</h2>
        ${codeSample(`${type.qualifiedName} value;`)}
      </section>

      ${renderNotes(type.notes)}
      ${renderExample(type.example)}

      <section class="api-section">
        <h2>Состав типа</h2>
        <div class="summary-list">
          ${summaryItem(properties.length, 'свойств')}
          ${summaryItem(methods.length, 'методов')}
          ${summaryItem(inheritedCount(properties) + inheritedCount(methods), 'унаследовано')}
        </div>
      </section>

      ${renderProperties(type, properties, requestedMember)}
      ${renderMethods(type, methods, requestedMember)}
      ${renderIconGallery(type)}
    `;
  }

  // gui.Icon: имена значков — таблицей со значками (набор тот же, что у сайта:
  // gui-renderer/icons.js собирается из packages/icons/svg вместе с реестром).
  function renderIconGallery(type) {
    if (type.qualifiedName !== 'gui.Icon') return '';
    const icons = window.IdylliumIcons;
    if (!icons || !Array.isArray(icons.names) || icons.names.length === 0) return '';
    const items = icons.names.map((name) => `
      <div class="icon-gallery-item" title="${escapeHtml(name)}">
        ${icons.svg(name, { size: 24 })}
        <code>${escapeHtml(name)}</code>
      </div>
    `).join('');
    return `
      <section class="api-section">
        <h2>Имена значков</h2>
        <p class="api-section-intro">Все ${icons.names.length} имён для свойства <code>icon</code> — тот же набор, что у сайта и Конструктора GUI. Имя пишется строкой: <code>pic.icon = "star";</code></p>
        <p class="api-section-intro">Значки взяты из набора <a href="https://aumphaadr.github.io/Klaarheid-Icons/" target="_blank" rel="noopener">Klaarheid Icons</a>, который разработан автором Idyllium и опубликован под лицензией MIT-0. На сайте набора значки можно рассмотреть и скачать в SVG и PNG.</p>
        <div class="icon-gallery">${items}</div>
      </section>
    `;
  }

  function renderProperties(type, properties, requestedMember) {
    if (properties.length === 0) return '';
    return `
      <section class="api-section">
        <h2>Свойства</h2>
        <div class="member-list">
          ${properties.map((entry) => renderProperty(type, entry, requestedMember)).join('')}
        </div>
      </section>
    `;
  }

  function renderMethods(type, methods, requestedMember) {
    if (methods.length === 0) return '';
    return `
      <section class="api-section">
        <h2>Методы</h2>
        <div class="member-list">
          ${methods.map((entry) => renderCallable(
            entry.member,
            'method',
            entry.owner,
            requestedMember,
            entry.owner !== type.qualifiedName,
          )).join('')}
        </div>
      </section>
    `;
  }

  function renderProperty(type, entry, requestedMember) {
    const property = entry.member;
    const inherited = entry.owner !== type.qualifiedName;
    const highlight = requestedMember === property.name ? ' member-highlight' : '';
    const callbacks = property.callbacks.length === 0 ? '' : `
      <ul class="callback-list">
        ${property.callbacks.map((callback) => `<li><code>${escapeHtml(callback)}</code></li>`).join('')}
      </ul>
    `;
    return `
      <article class="member-row property${highlight}" id="${memberId('property', property.name)}">
        <div class="member-head">
          <code class="member-signature">${escapeHtml(`${property.name}: ${property.type}`)}</code>
          ${property.readonly ? '<span class="ui-badge ui-badge--sm readonly-badge">только чтение</span>' : ''}
          ${inherited ? ownerBadge(entry.owner) : ''}
        </div>
        ${property.documentation ? `<p class="member-description">${inlineCodeHtml(property.documentation)}</p>` : ''}
        ${callbacks}
      </article>
    `;
  }

  function renderCallable(callable, kind, owner, requestedMember, inherited = false) {
    const highlight = requestedMember === callable.name ? ' member-highlight' : '';
    const accepted = callable.parameters
      .filter((parameter) => parameter.acceptedDescription || parameter.acceptedTypes.length > 0)
      .map((parameter) => {
        const acceptedTypes = parameter.acceptedDescription || parameter.acceptedTypes.join(', ');
        return `${parameter.name}: ${acceptedTypes}`;
      });
    const meta = accepted.length > 0
      ? `<p class="member-meta">Допустимые значения типов: ${escapeHtml(accepted.join('; '))}</p>`
      : '';

    return `
      <article class="member-row ${kind}${highlight}" id="${memberId(kind, callable.name)}">
        <div class="member-head">
          <code class="member-signature">${escapeHtml(callable.signature)}</code>
          ${inherited ? ownerBadge(owner) : ''}
        </div>
        ${callable.documentation ? `<p class="member-description">${inlineCodeHtml(callable.documentation)}</p>` : ''}
        ${meta}
      </article>
    `;
  }

  function renderConstant(constant, requestedMember) {
    const highlight = requestedMember === constant.name ? ' member-highlight' : '';
    return `
      <article class="member-row constant${highlight}" id="${memberId('constant', constant.name)}">
        <div class="member-head">
          <code class="member-signature">${escapeHtml(`${constant.name}: ${constant.type}`)}</code>
        </div>
        ${constant.documentation ? `<p class="member-description">${inlineCodeHtml(constant.documentation)}</p>` : ''}
      </article>
    `;
  }

  function renderNotes(notes) {
    if (!notes || notes.length === 0) return '';
    return `
      <section class="api-section">
        <h2>Правила</h2>
        <ul class="notes-list">
          ${notes.map((note) => `<li>${inlineCodeHtml(note)}</li>`).join('')}
        </ul>
      </section>
    `;
  }

  function renderExample(example) {
    if (!example) return '';
    return `
      <section class="api-section">
        <h2>Пример</h2>
        ${codeSample(example)}
      </section>
    `;
  }

  function renderFullExamples(examples) {
    if (!examples || examples.length === 0) return '';
    const onlyJson = examples.every((example) => example.language === 'json');
    return `
      <section class="api-section">
        <h2>${onlyJson ? 'Примеры данных' : 'Полные примеры'}</h2>
        <p class="api-section-intro">${onlyJson
          ? 'Эти фрагменты показывают структуру готовых JSON-данных.'
          : 'Эти примеры можно сохранить как самостоятельный <code>.idyl</code>-файл и запустить целиком.'}</p>
        <div class="full-example-list">
          ${examples.map((example) => `
            <article class="full-example">
              <h3>${escapeHtml(example.title)}</h3>
              ${example.description ? `<p>${inlineCodeHtml(example.description)}</p>` : ''}
              ${codeSample(example.code, example.language)}
            </article>
          `).join('')}
        </div>
      </section>
    `;
  }

  function codeSample(source, language = 'idyllium') {
    const languageId = language === 'json' ? 'json' : 'idyllium';
    const highlighted = languageId === 'json' ? highlightJson(source) : highlightIdyllium(source);
    const languageLabel = languageId === 'json'
      ? '<span class="ui-code-lang code-language">JSON</span>'
      : '';
    return `<div class="ui-code code-sample ${languageId}-code-sample">${languageLabel}<pre><code class="${languageId}-code">${highlighted}</code></pre><button class="ui-button ui-button--sm ui-code-copy copy-button" type="button" data-copy="${escapeAttribute(source)}">Копировать</button></div>`;
  }

  function highlightIdyllium(source) {
    return tokenize(source).map((token) => {
      const value = escapeHtml(token.text);
      return token.category === 'plain' ? value : `<span class="hl-${token.category}">${value}</span>`;
    }).join('');
  }

  function highlightJson(source) {
    const tokens = [];
    let position = 0;

    function push(text, category = 'plain') {
      tokens.push({ text, category });
    }

    function nextNonWhitespace(start) {
      let index = start;
      while (index < source.length && isWhitespace(source[index])) index++;
      return source[index] ?? '';
    }

    while (position < source.length) {
      const char = source[position];

      if (isWhitespace(char)) {
        const start = position;
        while (position < source.length && isWhitespace(source[position])) position++;
        push(source.slice(start, position));
        continue;
      }

      if (char === '/' && source[position + 1] === '/') {
        const start = position;
        while (position < source.length && source[position] !== '\n') position++;
        push(source.slice(start, position), 'comment');
        continue;
      }

      if (char === '/' && source[position + 1] === '*') {
        const start = position;
        position += 2;
        while (position < source.length && !(source[position] === '*' && source[position + 1] === '/')) position++;
        if (position < source.length) position += 2;
        push(source.slice(start, position), 'comment');
        continue;
      }

      if (char === '"') {
        const start = position++;
        while (position < source.length) {
          if (source[position] === '\\' && position + 1 < source.length) {
            position += 2;
            continue;
          }
          if (source[position] === '"') {
            position++;
            break;
          }
          position++;
        }
        push(source.slice(start, position), nextNonWhitespace(position) === ':' ? 'jsonKey' : 'string');
        continue;
      }

      const number = source.slice(position).match(/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/);
      if (number) {
        push(number[0], 'number');
        position += number[0].length;
        continue;
      }

      const literal = source.slice(position).match(/^(?:true|false|null)\b/);
      if (literal) {
        push(literal[0], 'keyword');
        position += literal[0].length;
        continue;
      }

      if ('{}[],:'.includes(char)) {
        push(char, 'brackets');
        position++;
        continue;
      }

      push(char);
      position++;
    }

    return tokens.map((token) => {
      const value = escapeHtml(token.text);
      return token.category === 'plain' ? value : `<span class="hl-${token.category}">${value}</span>`;
    }).join('');
  }

  function tokenize(source) {
    const tokens = [];
    const userClasses = extractClassNames(source);
    const importedModules = extractImportedModules(source);
    let position = 0;

    function nextNonWhitespace(start) {
      let index = start;
      while (index < source.length && isWhitespace(source[index])) index++;
      return source[index] ?? '';
    }

    function significantToken(depth) {
      let remaining = depth;
      for (let i = tokens.length - 1; i >= 0; i--) {
        if (tokens[i].category === 'plain') continue;
        if (remaining === 0) return tokens[i];
        remaining--;
      }
      return null;
    }

    // Имя с большой буквы — класснейм только в позиции класса, а не всегда.
    function isClassNamePosition(position) {
      if (/^\s+[a-zA-Z_\u0400-\u04FF][a-zA-Z0-9_\u0400-\u04FF]*\s*(?:[=;,)(\[]|$)/.test(source.slice(position))) return true;
      if (nextNonWhitespace(position) === '(') return true;
      const previous = lastSignificantToken();
      if (previous && (previous.text === 'extends' || previous.text === 'class')) return true;
      if (previous && previous.text === '<') {
        const beforeAngle = significantToken(1);
        if (beforeAngle && (beforeAngle.text === 'array' || beforeAngle.text === 'dyn_array')) return true;
      }
      return false;
    }

    function lastSignificantToken() {
      for (let index = tokens.length - 1; index >= 0; index--) {
        if (tokens[index].category !== 'plain') return tokens[index];
      }
      return null;
    }

    function tokenBeforeDot() {
      let dotFound = false;
      for (let index = tokens.length - 1; index >= 0; index--) {
        if (tokens[index].category === 'plain') continue;
        if (tokens[index].text === '.') {
          dotFound = true;
          continue;
        }
        if (dotFound) return tokens[index];
      }
      return null;
    }

    while (position < source.length) {
      const char = source[position];

      if (isWhitespace(char)) {
        let value = '';
        while (position < source.length && isWhitespace(source[position])) value += source[position++];
        tokens.push({ text: value, category: 'plain' });
        continue;
      }

      if (char === '/' && source[position + 1] === '/') {
        let value = '';
        while (position < source.length && source[position] !== '\n') value += source[position++];
        tokens.push({ text: value, category: 'comment' });
        continue;
      }

      if (char === '/' && source[position + 1] === '*') {
        let value = '/*';
        position += 2;
        while (position < source.length) {
          if (source[position] === '*' && source[position + 1] === '/') {
            value += '*/';
            position += 2;
            break;
          }
          value += source[position++];
        }
        tokens.push({ text: value, category: 'comment' });
        continue;
      }

      if (char === '"' || char === "'") {
        const quote = char;
        let value = quote;
        position++;
        while (position < source.length && source[position] !== quote) {
          if (source[position] === '\\' && position + 1 < source.length) {
            value += source[position] + source[position + 1];
            position += 2;
          } else if (source[position] === '\n') {
            break;
          } else {
            value += source[position++];
          }
        }
        if (source[position] === quote) value += source[position++];
        tokens.push({ text: value, category: 'string' });
        continue;
      }

      if (isDigit(char)) {
        let value = '';
        while (position < source.length && (isDigit(source[position]) || source[position] === '.')) value += source[position++];
        tokens.push({ text: value, category: 'number' });
        continue;
      }

      if (isIdentStart(char)) {
        let value = '';
        while (position < source.length && isIdentPart(source[position])) value += source[position++];

        let category = 'object';
        const previous = lastSignificantToken();
        const afterDot = previous !== null && previous.text === '.';
        const next = nextNonWhitespace(position);

        if (afterDot) {
          const owner = tokenBeforeDot();
          const afterImportedModule = owner !== null && importedModules.has(owner.text);
          const isQualifiedTypePosition = /^\s+[a-zA-Z_][a-zA-Z0-9_]*\s*(?:[=;,)\[]|$)/
            .test(source.slice(position));
          if (QUALIFIED_TYPES.has(value) || isQualifiedTypePosition) category = 'className';
          else if (afterImportedModule && isPascalCase(value)) category = 'className';
          else if (next === '(') category = 'function';
        } else if (TYPES.has(value)) {
          category = 'typeName';
        } else if (KEYWORDS.has(value)) {
          category = 'keyword';
        } else if (userClasses.has(value) || (isPascalCase(value) && isClassNamePosition(position))) {
          category = 'className';
        } else if (next === '(') {
          category = 'function';
        }

        tokens.push({ text: value, category });
        continue;
      }

      const pair = source.substring(position, position + 2);
      if (['==', '!=', '<=', '>=', '+=', '-=', '*=', '/=', '%='].includes(pair)) {
        tokens.push({ text: pair, category: 'brackets' });
        position += 2;
        continue;
      }

      if ('+-*/%<>=!{}[]();,.:~'.includes(char)) {
        tokens.push({ text: char, category: 'brackets' });
        position++;
        continue;
      }

      tokens.push({ text: char, category: 'plain' });
      position++;
    }

    return tokens;
  }

  function isDigit(char) {
    return char >= '0' && char <= '9';
  }

  function isIdentStart(char) {
    return /^[a-zA-Z_\u00C0-\u024F\u0400-\u04FF]$/u.test(char);
  }

  function isIdentPart(char) {
    return /^[a-zA-Z0-9_\u00C0-\u024F\u0400-\u04FF]$/u.test(char);
  }

  function isWhitespace(char) {
    return char === ' ' || char === '\t' || char === '\r' || char === '\n';
  }

  function isPascalCase(value) {
    return value.length > 0 && value[0] >= 'A' && value[0] <= 'Z';
  }

  function extractClassNames(source) {
    const result = new Set();
    const pattern = /\bclass\s+([A-Z][a-zA-Z0-9_]*)/gu;
    let match;
    while ((match = pattern.exec(source)) !== null) result.add(match[1]);
    return result;
  }

  function extractImportedModules(source) {
    const result = new Set();
    const pattern = /\buse\s+([a-zA-Z_][a-zA-Z0-9_]*)\s*;/gu;
    let match;
    while ((match = pattern.exec(source)) !== null) result.add(match[1]);
    return result;
  }

  function summaryItem(value, label) {
    return `<div class="summary-item"><strong>${value}</strong><span>${escapeHtml(label)}</span></div>`;
  }

  function breadcrumbs(items) {
    return `<div class="breadcrumbs">${items.map((item, index) => {
      const separator = index === 0 ? '' : '<span>/</span>';
      const content = item.href
        ? `<a href="${item.href}">${escapeHtml(item.label)}</a>`
        : `<span>${escapeHtml(item.label)}</span>`;
      return separator + content;
    }).join('')}</div>`;
  }

  function ownerBadge(owner) {
    return `<span class="ui-badge ui-badge--sm owner-badge">из ${escapeHtml(owner)}</span>`;
  }

  function collectProperties(type) {
    return collectMembers(type, 'properties');
  }

  function collectMethods(type) {
    return collectMembers(type, 'methods');
  }

  function collectMembers(type, key) {
    const chain = [];
    let current = type;
    const seen = new Set();
    while (current && !seen.has(current.qualifiedName)) {
      seen.add(current.qualifiedName);
      chain.unshift(current);
      current = current.baseType ? findType(current.baseType) : null;
    }

    const members = new Map();
    for (const owner of chain) {
      for (const member of owner[key]) {
        members.set(member.name, { owner: owner.qualifiedName, member });
      }
    }
    return [...members.values()].sort((left, right) => left.member.name.localeCompare(right.member.name));
  }

  function inheritedCount(entries) {
    return entries.filter((entry) => {
      const current = routeParts();
      return entry.owner !== `${current[0]}.${current[1]}`;
    }).length;
  }

  function findType(qualifiedName) {
    const split = qualifiedName.indexOf('.');
    if (split < 1) return null;
    const module = state.modules.get(qualifiedName.slice(0, split));
    return module?.types.find((type) => type.name === qualifiedName.slice(split + 1)) || null;
  }

  function typeRoute(qualifiedName) {
    const split = qualifiedName.indexOf('.');
    if (split < 1) return encodePart(qualifiedName);
    return `${encodePart(qualifiedName.slice(0, split))}/${encodePart(qualifiedName.slice(split + 1))}`;
  }

  function buildSearchEntries(api) {
    const entries = [
      {
        kind: 'язык',
        label: 'Встроенные функции',
        href: routeUrl('globals'),
        searchText: 'встроенные функции globals',
      },
    ];

    for (const page of api.language) {
      entries.push(searchEntry(
        'язык',
        page.title,
        routeUrl('language', page.id),
        `${page.description} ${page.sections.map((section) => section.title).join(' ')}`,
      ));
    }

    for (const global of api.globals) {
      entries.push(searchEntry('функция', global.name, `${routeUrl('globals')}#${encodePart(global.name)}`, `global ${global.signature}`));
    }

    for (const module of api.modules) {
      entries.push(searchEntry('библиотека', module.name, routeUrl(module.name), `${module.title} ${module.description}`));
      for (const fn of module.functions) {
        entries.push(searchEntry('функция', `${module.name}.${fn.name}`, `${routeUrl(module.name)}#${encodePart(fn.name)}`, fn.signature));
      }
      for (const constant of module.constants) {
        entries.push(searchEntry('константа', `${module.name}.${constant.name}`, `${routeUrl(module.name)}#${encodePart(constant.name)}`, constant.type));
      }
      for (const type of module.types) {
        const typeHref = typeUrl(module.name, type.name);
        entries.push(searchEntry('тип', type.qualifiedName, typeHref, type.description));
        for (const property of type.properties) {
          entries.push(searchEntry('свойство', `${type.qualifiedName}.${property.name}`, `${typeHref}#${encodePart(property.name)}`, property.documentation));
        }
        for (const method of type.methods) {
          entries.push(searchEntry('метод', `${type.qualifiedName}.${method.name}`, `${typeHref}#${encodePart(method.name)}`, method.signature));
        }
      }
    }
    return entries;
  }

  function searchEntry(kind, label, href, extra = '') {
    return {
      kind,
      label,
      href,
      searchText: `${kind} ${label} ${extra || ''}`.toLocaleLowerCase('ru'),
    };
  }

  function revealRequestedMember(parts) {
    requestAnimationFrame(() => {
      const target = document.querySelector('.member-highlight');
      if (target) target.scrollIntoView({ block: 'center', behavior: 'smooth' });
    });
  }

  function renderNotFound(name) {
    els.view.innerHTML = `
      <div class="ui-state ui-state--error error-state">
        <h1>Символ не найден</h1>
        <p>В текущем API нет элемента <code>${escapeHtml(name)}</code>.</p>
      </div>
    `;
  }

  function renderFatalError(error) {
    console.error(error);
    // Обычная причина — мигнувшая сеть или недокачанный файл; совет
    // обновить страницу решает почти все такие случаи (просьба владельца,
    // 2026-08-29).
    els.view.innerHTML = `
      <div class="ui-state ui-state--error error-state">
        <h1>Документация не загрузилась</h1>
        <p>${escapeHtml(String(error?.message || error))}</p>
        <p>Попробуйте обновить страницу — чаще всего этого достаточно.
        Если не помогло, проверьте подключение к интернету.</p>
      </div>
    `;
  }

  async function fetchJson(url) {
    const response = await fetch(url, { cache: 'no-cache' });
    if (!response.ok) throw new Error(`cannot load ${url}: HTTP ${response.status}`);
    return response.json();
  }

  async function copyText(button, text) {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const input = document.createElement('textarea');
      input.value = text;
      input.style.position = 'fixed';
      input.style.opacity = '0';
      document.body.appendChild(input);
      input.select();
      document.execCommand('copy');
      input.remove();
    }
    const oldText = button.textContent;
    button.textContent = 'Скопировано';
    button.classList.add('copied', 'is-done');
    setTimeout(() => {
      button.textContent = oldText;
      button.classList.remove('copied', 'is-done');
    }, 1000);
  }

  function routeParts() {
    let path = decodeURIComponent(location.pathname);
    if (!path.startsWith(ROOT_PATH)) return [];
    // Прямой заход мог прийти и как /gui, и как /gui.html, и со слэшем.
    path = path.slice(ROOT_PATH.length).replace(/\.html$/u, '').replace(/\/+$/u, '');
    // Каталог модуля мог открыться и как /gui, и как /gui/ — после среза
    // index.html оба дают одинаковые части маршрута.
    return path.replace(/\/index$/u, '').split('/').filter(Boolean);
  }

  function memberId(kind, name) {
    return `${kind}-${String(name).replace(/[^a-zA-Z0-9_-]/gu, '-')}`;
  }

  function encodePart(value) {
    return encodeURIComponent(value);
  }

  function escapeHtml(value) {
    return String(value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function inlineCodeHtml(value) {
    return String(value).split(/(`[^`]+`)/gu).map((part) => {
      if (part.startsWith('`') && part.endsWith('`')) {
        return `<code>${escapeHtml(part.slice(1, -1))}</code>`;
      }
      return escapeHtml(part);
    }).join('');
  }

  function escapeAttribute(value) {
    return escapeHtml(value).replace(/'/g, '&#39;');
  }
})();
