// SPDX-License-Identifier: GPL-3.0-or-later
// mae-org para las pruebas en Node, cargado con la misma comprobación de huella que en el navegador.
import { cargarMaeOrg } from "../../src/mae-org/cargar";
import { bytesWasm } from "./bytes";

export { bytesWasm };
export const maeOrg = await cargarMaeOrg(bytesWasm());
