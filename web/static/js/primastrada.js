/* PrimaStrada — contact panel behaviour. */
(function () {
  'use strict';

  var trigger = document.getElementById('ps-contact-trigger');
  var panel = document.getElementById('ps-contact-panel');
  var form = document.getElementById('ps-form');
  var sent = document.getElementById('ps-sent');
  var sentName = document.getElementById('ps-sent-name');

  if (!trigger || !panel || !form || !sent) { return; }

  var submit = form.querySelector('.ps-form__submit');
  var submitLabel = form.querySelector('.ps-form__submit-label');
  var fields = [
    document.getElementById('ps-name'),
    document.getElementById('ps-email'),
    document.getElementById('ps-message')
  ].filter(Boolean);

  var EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
  var PANEL_MS = 520;
  var SEND_MS = 1150;
  var sending = false;

  function fieldOf(input) {
    return input.closest('.ps-field');
  }

  function setError(input, message) {
    var field = fieldOf(input);
    if (!field) { return; }
    var slot = field.querySelector('.ps-field__error');
    if (message) {
      field.classList.add('has-error');
      input.setAttribute('aria-invalid', 'true');
      if (slot) { slot.textContent = message; }
    } else {
      field.classList.remove('has-error');
      input.removeAttribute('aria-invalid');
      if (slot) { slot.textContent = ''; }
    }
  }

  function check(input) {
    var value = (input.value || '').trim();
    if (!value) {
      setError(input, input.getAttribute('data-empty') || 'This field is required.');
      return false;
    }
    if (input.type === 'email' && !EMAIL.test(value)) {
      setError(input, 'Please enter a valid email address.');
      return false;
    }
    setError(input, '');
    return true;
  }

  fields.forEach(function (input) {
    input.addEventListener('input', function () {
      var field = fieldOf(input);
      if (field && field.classList.contains('has-error')) { check(input); }
    });
    input.addEventListener('blur', function () {
      if ((input.value || '').trim()) { check(input); }
    });
  });

  function reflow() {
    return panel.offsetHeight;
  }

  function open() {
    trigger.setAttribute('aria-expanded', 'true');
    panel.hidden = false;
    reflow();
    panel.style.maxHeight = panel.scrollHeight + 'px';
    panel.classList.add('is-open');
    window.setTimeout(function () {
      var first = form.querySelector('input, textarea');
      if (first) { first.focus(); }
    }, PANEL_MS);
  }

  function close() {
    trigger.setAttribute('aria-expanded', 'false');
    panel.classList.remove('is-open');
    panel.style.maxHeight = panel.scrollHeight + 'px';
    reflow();
    panel.style.maxHeight = '0px';
    window.setTimeout(function () { panel.hidden = true; }, PANEL_MS);
  }

  panel.addEventListener('transitionend', function (event) {
    if (event.target !== panel || event.propertyName !== 'max-height') { return; }
    if (panel.classList.contains('is-open')) { panel.style.maxHeight = 'none'; }
  });

  trigger.addEventListener('click', function () {
    if (trigger.getAttribute('aria-expanded') === 'true') { close(); } else { open(); }
  });

  form.addEventListener('submit', function (event) {
    event.preventDefault();
    if (sending) { return; }

    var invalid = null;
    fields.forEach(function (input) {
      if (!check(input) && !invalid) { invalid = input; }
    });
    if (invalid) { invalid.focus(); return; }

    sending = true;
    submit.disabled = true;
    submitLabel.textContent = 'Sending\u2026';

    window.setTimeout(function () {
      var from = panel.scrollHeight;
      var first = (fields[0].value || '').trim().split(/\s+/)[0];

      sentName.textContent = first ? ', ' + first : '';
      form.hidden = true;
      trigger.hidden = true;
      sent.hidden = false;

      panel.style.maxHeight = from + 'px';
      reflow();
      panel.style.maxHeight = panel.scrollHeight + 'px';
      sent.focus();
    }, SEND_MS);
  });
}());