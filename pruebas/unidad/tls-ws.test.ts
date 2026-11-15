// SPDX-License-Identifier: GPL-3.0-or-later
// El certificado del escucha WebSocket del entorno (desarrollo/tls-ws.ts): a nombre de 127.0.0.1 y
// localhost, firmado con su clave, y que un cliente que lo fija habla con quien lo presenta y con
// nadie más.
import { X509Certificate, createPrivateKey } from "node:crypto";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { connect, createServer } from "node:tls";
import { describe, expect, it } from "vitest";
import { crearCertificadoTls } from "../../desarrollo/tls-ws.ts";

function saludar(puerto: number, ca: string, host: string): Promise<string> {
  return new Promise((bien) => {
    const s = connect({
      host,
      port: puerto,
      ca,
      ...(host === "localhost" ? { servername: host } : {}),
    });
    s.on("secureConnect", () => {
      bien("ok");
      s.destroy();
    });
    s.on("error", (e: NodeJS.ErrnoException) => {
      bien(e.code ?? e.message);
    });
  });
}

describe("el certificado del escucha WebSocket", () => {
  it("ECDSA P-256, autofirmado, para 127.0.0.1 y localhost, con su clave", () => {
    const ahora = new Date("2026-11-14T12:00:00Z");
    const t = crearCertificadoTls(ahora);
    const c = new X509Certificate(t.certificado);
    expect(c.publicKey.asymmetricKeyType).toBe("ec");
    expect(c.publicKey.asymmetricKeyDetails?.namedCurve).toBe("prime256v1");
    expect(c.verify(c.publicKey)).toBe(true);
    expect(c.subject).toBe(c.issuer);
    expect(c.subjectAltName).toBe("IP Address:127.0.0.1, DNS:localhost");
    expect(c.checkIP("127.0.0.1")).toBe("127.0.0.1");
    expect(c.checkHost("localhost")).toBe("localhost");
    expect(c.checkIP("10.0.0.1")).toBeUndefined();
    expect(c.checkPrivateKey(createPrivateKey(t.clave))).toBe(true);
    expect(new Date(c.validFrom).getTime()).toBeLessThan(ahora.getTime());
    expect(new Date(c.validTo).getTime()).toBeGreaterThan(ahora.getTime() + 365 * 24 * 3600e3);
  });

  it("un cliente que lo fija habla con quien lo presenta, y no con otro certificado", async () => {
    const t = crearCertificadoTls();
    const otro = crearCertificadoTls();
    const servidor = createServer({ key: t.clave, cert: t.certificado }, (s) => s.end());
    servidor.listen(0, "127.0.0.1");
    await once(servidor, "listening");
    const { port } = servidor.address() as AddressInfo;
    try {
      expect(await saludar(port, t.certificado, "127.0.0.1")).toBe("ok");
      expect(await saludar(port, t.certificado, "localhost")).toBe("ok");
      expect(await saludar(port, otro.certificado, "127.0.0.1")).toBe(
        "DEPTH_ZERO_SELF_SIGNED_CERT",
      );
    } finally {
      servidor.close();
    }
  });
});
