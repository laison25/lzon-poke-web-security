export function setText(element, value) {
  element.textContent = String(value ?? '');
  return element;
}
