/* chat.js — DOM wiring for the hero agent panel.
 *
 * Knows nothing about which model (if any) answers. It renders lines and
 * calls Agent.create(...).send(message, history). Everything model-specific
 * lives in agent.js.
 *
 * User text is only ever written via textContent / createTextNode, never
 * innerHTML.
 */
(function (global, document) {
  'use strict';

  var terminal = document.getElementById('agent-terminal');
  var log = document.getElementById('agent-log');
  var form = document.getElementById('agent-form');
  var input = document.getElementById('agent-input');
  var sendButton = document.getElementById('agent-send');
  var tag = document.getElementById('agent-tag');

  if (!terminal || !log || !form || !input) { return; }

  var agent = global.Agent && global.Agent.create({
    provider: terminal.getAttribute('data-provider') || 'mock'
  });

  if (!agent) { return; }

  var who = agent.label ? agent.label.toLowerCase() : 'agent';

  /* The seeded greeting is server-rendered, so it can't know the provider.
   * Swap its name + separator for the generated ones, so agent.label stays the
   * single source of truth and both paths render identically. */
  var seeded = log.querySelector('.chat-line');
  if (seeded) {
    var stale = seeded.querySelectorAll('.chat-line__who, .chat-line__sep');
    for (var i = 0; i < stale.length; i++) {
      stale[i].parentNode.removeChild(stale[i]);
    }
    seeded.insertBefore(labelGroup(who), seeded.firstChild);
  }

  if (tag) {
    tag.textContent = who;
    if (agent.id !== 'mock') { tag.className += ' terminal__tag--live'; }
  }

  /* Rolling conversation history — a real provider will want this later. */
  var history = [];
  var queue = [];
  var busy = false;

  /* Idle hint over the empty input. Native :placeholder-shown can't be
   * reached from a sibling, so chat.js keeps .is-empty in sync instead. */
  var field = input.parentNode;
  var caret = document.getElementById('agent-caret');
  var probe = null;

  function syncHint() {
    if (field && field.classList) {
      field.classList.toggle('is-empty', input.value === '');
    }
  }

  /* Console block cursor.
   *
   * The caret is drawn by measuring the text that precedes it rather than
   * multiplying a fixed character width, so it stays put even when a glyph
   * falls back to another font (emoji, CJK). Its width is the advance of the
   * character it is about to overwrite — a space at end of input — which is
   * how a real terminal block behaves. */
  if (caret && field && field.classList) {
    probe = document.createElement('span');
    probe.setAttribute('aria-hidden', 'true');
    probe.style.cssText =
      'position:absolute;top:-9999px;left:0;visibility:hidden;white-space:pre;' +
      'pointer-events:none;';

    var cs = global.getComputedStyle(input);
    probe.style.fontFamily = cs.fontFamily;
    probe.style.fontSize = cs.fontSize;
    probe.style.fontWeight = cs.fontWeight;
    probe.style.fontStyle = cs.fontStyle;
    probe.style.letterSpacing = cs.letterSpacing;

    document.body.appendChild(probe);
    field.classList.add('has-caret');
  }

  function placeCaret() {
    if (!caret || !probe || !field || !field.classList) { return; }

    var start = input.selectionStart;
    var end = input.selectionEnd;

    /* A text selection has no caret of its own. Bail before measuring so a
     * mouse drag doesn't force layout on every selectionchange. */
    if (start === null || start !== end) {
      field.classList.add('is-selection');
      return;
    }
    field.classList.remove('is-selection');

    probe.textContent = input.value.slice(0, start);
    var x = probe.getBoundingClientRect().width - input.scrollLeft;

    probe.textContent = input.value.charAt(start) || ' ';

    caret.style.left = x + 'px';
    caret.style.width = probe.getBoundingClientRect().width + 'px';
  }

  /* `selectionchange` is the one that matters. The click event fires BEFORE
   * the browser settles the new caret position, so listening for click alone
   * leaves the block stranded where the selection used to be.
   * `selectionEnd`/`setBaseAndExtent` and older engines still get the direct
   * events as a fallback. */
  ['input', 'keyup', 'click', 'select', 'focus', 'scroll'].forEach(function (type) {
    input.addEventListener(type, placeCaret);
  });

  document.addEventListener('selectionchange', function () {
    if (document.activeElement === input) { placeCaret(); }
  });

  global.addEventListener('resize', placeCaret);

  /* IME composition moves the caret unpredictably; hold the block off until
   * the composition settles. */
  input.addEventListener('compositionstart', function () {
    if (field && field.classList) { field.classList.add('is-selection'); }
  });
  input.addEventListener('compositionend', function () {
    placeCaret();
  });

  /* "mock ›" — the separator is real text (not CSS content) so the boundary
   * survives copy/paste and shows up in textContent. It's its own flex item
   * so it always sits tight against the message, while the names stay
   * left-aligned in a fixed-width column. */
  function labelNode(name) {
    var wrap = document.createElement('span');
    wrap.className = 'chat-line__who';
    wrap.textContent = name;
    return wrap;
  }

  function sepNode() {
    var sep = document.createElement('span');
    sep.className = 'chat-line__sep';
    sep.setAttribute('aria-hidden', 'true');
    sep.textContent = '›';
    return sep;
  }

  /* name + separator as one unit, so the seeded greeting and every generated
   * line render identically. */
  function labelGroup(name) {
    var frag = document.createDocumentFragment();
    frag.appendChild(labelNode(name));
    /* Whitespace-only text nodes: flex ignores them for layout (the gap rule
     * supplies the spacing) but they keep textContent readable —
     * "mock › hey" instead of "mock›hey". */
    frag.appendChild(document.createTextNode(' '));
    frag.appendChild(sepNode());
    frag.appendChild(document.createTextNode(' '));
    return frag;
  }

  function atBottom() {
    return log.scrollHeight - log.scrollTop - log.clientHeight < 48;
  }

  function scrollToBottom() {
    log.scrollTop = log.scrollHeight;
  }

  /* mods: space-separated state words, e.g. 'agent' or 'agent is-pending'. */
  function line(mods, label, text) {
    var row = document.createElement('div');
    row.className = 'chat-line chat-line--' + mods;

    var body = document.createElement('span');
    body.className = 'chat-line__text';
    body.textContent = text;

    row.appendChild(labelGroup(label));
    row.appendChild(body);
    log.appendChild(row);

    return { row: row, body: body };
  }

  function setBusy(next) {
    /* Deliberately does NOT disable the send button: a disabled submit button
     * suppresses the form's implicit submission, so Enter would silently do
     * nothing mid-reply. Queuing is a valid action, so both Enter and the
     * button stay live and messages run in order. */
    busy = next;
    terminal.classList.toggle('is-busy', next);
  }

  function send(message) {
    var text = (message || '').trim();
    if (!text) { return; }

    /* Echo immediately, even if we end up queuing — the input is already
     * cleared, so anything else reads as a dropped message. */
    line('user', 'you', text);

    /* Don't run input typed mid-reply concurrently; take it in order. */
    if (busy) {
      queue.push(text);
      scrollToBottom();
      return;
    }

    run(text);
  }

  /* "working…" placeholder, replaced by the first token that arrives. */
  function showWorking(body) {
    body.textContent = 'working';
    var dots = document.createElement('span');
    dots.className = 'chat-ellipsis';
    for (var i = 0; i < 3; i++) {
      dots.appendChild(document.createElement('span')).textContent = '.';
    }
    body.appendChild(dots);
  }

  function run(text) {
    var stick = atBottom();
    history.push({ role: 'user', content: text });

    var pending = line('agent is-pending', who, '');
    showWorking(pending.body);

    setBusy(true);
    if (stick) { scrollToBottom(); }

    /* Tokens are typed into the pending row as they arrive. Assignment goes
     * through textContent only — model output is untrusted and must never be
     * parsed as markup. */
    var streamed = '';
    var started = false;

    agent.send(text, history.slice(0, -1), {
      onToken: function (chunk) {
        if (!started) {
          started = true;
          /* Clearing textContent drops the placeholder's child nodes. */
          pending.body.textContent = '';
        }
        streamed += chunk;
        pending.body.textContent = streamed;
        if (stick) { scrollToBottom(); }
      }
    }).then(function (reply) {
      var replyText = (reply && reply.text) || streamed || '\u2026';

      if (started) {
        /* Already rendered into the pending row token by token — settle it in
         * place instead of removing and re-adding the line, which would flash
         * and could scroll-jump. */
        pending.body.textContent = replyText;
        pending.row.classList.remove('is-pending');
      } else {
        pending.row.parentNode.removeChild(pending.row);
        line('agent', who, replyText);
      }
      history.push({ role: 'assistant', content: replyText });
    }).catch(function (err) {
      var msg = 'agent failed: ' + (err && err.message ? err.message : err);
      if (started) {
        /* Keep the partial answer visible and mark the break. */
        pending.body.textContent = streamed + '\n\n' + msg;
        pending.row.classList.remove('is-pending');
      } else {
        pending.row.parentNode.removeChild(pending.row);
        line('sys', 'err', msg);
      }
    }).then(function () {
      setBusy(false);
      scrollToBottom();
      if (queue.length) { run(queue.shift()); }
    });
  }

  form.addEventListener('submit', function (event) {
    event.preventDefault();
    var value = input.value;
    input.value = '';
    syncHint();
    send(value);
  });

  input.addEventListener('input', syncHint);
  syncHint();
  placeCaret();

  /* Clicking the transcript focuses the input, the way a real terminal does.
   * Uses click (not mousedown) because the log is focusable via tabindex and
   * would otherwise win the focus race; and it skips the jump when the click
   * was really a text selection the user wants to copy. */
  terminal.addEventListener('click', function (event) {
    if (event.target === sendButton || event.target.closest('a')) { return; }
    var selection = global.getSelection ? global.getSelection() : null;
    if (selection && !selection.isCollapsed) { return; }
    input.focus();
  });

  scrollToBottom();
}(window, document));