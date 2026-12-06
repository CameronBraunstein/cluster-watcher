'use strict';
void window.promptHost.read().then((options) => {
  document.title = options.title;
  document.getElementById('prompt').textContent = options.prompt;
  const input = document.getElementById('value');
  input.type = options.password ? 'password' : 'text';
  input.placeholder = options.placeholder;
  input.value = options.value;
  input.focus();
  document.querySelector('form').addEventListener('submit', (event) => {
    event.preventDefault();
    window.promptHost.answer(input.value);
    input.value = '';
  });
  document.getElementById('cancel').onclick = () => window.promptHost.answer(undefined);
  window.addEventListener('keydown', (event) => { if (event.key === 'Escape') window.promptHost.answer(undefined); });
});
