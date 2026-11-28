// SPDX-License-Identifier: GPL-3.0-or-later
// Elegir un fichero con el texto en español: el control nativo (<input type=file>) dice «Choose File» y
// «No file chosen» en el idioma del navegador, no en el de la página. Aquí, un botón con su texto abre
// el control (que queda oculto, con su etiqueta y sus ficheros como siempre) y, al lado, el nombre del
// fichero elegido o que no hay ninguno. Quien llama pone el foco en `button` (el control oculto no lo
// toma) y llama a `refresh` si vacía el control.

export interface FilePicker {
  button: HTMLButtonElement;
  refresh: () => void;
}

export function mountFilePicker(
  input: HTMLInputElement,
  text: { choose: string; none: string },
): FilePicker {
  const button = document.createElement("button");
  button.type = "button";
  button.id = `${input.id}-elegir`;
  button.className = "elegir-fichero";
  button.textContent = text.choose;
  const chosen = document.createElement("span");
  chosen.id = `${input.id}-elegido`;
  chosen.className = "fichero-elegido";
  button.setAttribute("aria-describedby", chosen.id);
  const refresh = () => {
    chosen.textContent = input.files?.[0]?.name ?? text.none;
  };
  input.hidden = true;
  input.after(button, " ", chosen);
  button.addEventListener("click", () => {
    input.click();
  });
  input.addEventListener("change", refresh);
  refresh();
  return { button, refresh };
}
