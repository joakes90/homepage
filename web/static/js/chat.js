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
   * Relabel it here so agent.label stays the single source of truth. */
  var seeded = log.querySelector('.chat-line .chat-line__who');
  if (seeded) { seeded.textContent = who; }

  if (tag) {
    tag.textContent = who;
    if (agent.id !== 'mock') { tag.className += ' terminal__tag--live'; }
  }

  /* Rolling conversation history — a real provider will want this later. */
  var history = [];
  var queue = [];
  var busy = false;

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

    var whoEl = document.createElement('span');
    whoEl.className = 'chat-line__who';
    whoEl.textContent = label;

    var body = document.createElement('span');
    body.className = 'chat-line__text';
    body.textContent = text;

    row.appendChild(whoEl);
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

  function run(text) {
    var stick = atBottom();
    history.push({ role: 'user', content: text });

    var pending = line('agent is-pending', who, '');
    pending.body.appendChild(document.createTextNode('working'));
    var dots = document.createElement('span');
    dots.className = 'chat-ellipsis';
    dots.appendChild(document.createElement('span')).textContent = '.';
    dots.appendChild(document.createElement('span')).textContent = '.';
    dots.appendChild(document.createElement('span')).textContent = '.';
    pending.body.appendChild(dots);

    setBusy(true);
    if (stick) { scrollToBottom(); }

    agent.send(text, history.slice(0, -1)).then(function (reply) {
      var replyText = (reply && reply.text) || '\u2026';
      pending.row.parentNode.removeChild(pending.row);
      line('agent', who, replyText);
      history.push({ role: 'assistant', content: replyText });
    }).catch(function (err) {
      pending.row.parentNode.removeChild(pending.row);
      line('sys', 'err', 'agent failed: ' + (err && err.message ? err.message : err));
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
    send(value);
  });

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