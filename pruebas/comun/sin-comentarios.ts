// El código de un fichero sin sus comentarios, para las pruebas que buscan una llamada en el fuente
// (app.ts corre al importarse y no se monta en una prueba): una llamada comentada no cuenta.
// Quita /* … */ y // hasta el final de la línea; una «//» justo detrás
// de «:» o de una comilla (una URL, una cadena) se queda.
export function sinComentarios(fuente: string): string {
  return fuente.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
}
