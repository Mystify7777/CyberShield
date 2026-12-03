import tls from "tls";
import { withOutboundSlot, withTimeout } from "./networkUtils.js";
import { createPinnedLookup, validateTarget } from "./urlUtils.js";

const SSL_TIMEOUT_MS = 6000;

export const runSslTlsCheck = async (rawUrl, signal) => {
  try {
    const target = await withTimeout(validateTarget(rawUrl), SSL_TIMEOUT_MS, signal);

    return await withOutboundSlot(
      () => new Promise((resolve) => {
        let settled = false;

        const finish = (result) => {
          if (settled) return;
          settled = true;
          signal?.removeEventListener("abort", abortSocket);
          resolve(result);
        };

        const socket = tls.connect(
          {
            host: target.hostname,
            port: target.port,
            lookup: createPinnedLookup(target),
            servername: target.hostname,
            rejectUnauthorized: false
          },
          () => {
            const cert = socket.getPeerCertificate();

            if (!cert || Object.keys(cert).length === 0) {
              socket.end();
              finish({
                valid: false,
                issuer: "Unknown",
                expiresAt: null,
                daysRemaining: null,
                error: "No certificate returned",
                reason: "network_error"
              });
              return;
            }

            const expiresAt = cert.valid_to ? new Date(cert.valid_to) : null;
            const daysRemaining = expiresAt
              ? Math.floor((expiresAt.getTime() - Date.now()) / (1000 * 60 * 60 * 24))
              : null;

            const validByDate = typeof daysRemaining === "number" ? daysRemaining >= 0 : false;
            const hasAuthorizationError = Boolean(socket.authorizationError);
            const hasTrustedChain = Boolean(socket.authorized) && !hasAuthorizationError;

            finish({
              valid: hasTrustedChain && validByDate,
              issuer: cert.issuer?.CN || cert.issuer?.O || "Unknown",
              expiresAt: expiresAt ? expiresAt.toISOString() : null,
              daysRemaining,
              error: socket.authorizationError || null,
              reason: "success"
            });

            socket.end();
          }
        );

        const abortSocket = () => {
          socket.destroy(signal?.reason instanceof Error
            ? signal.reason
            : new Error("TLS check aborted"));
          finish({
            valid: false,
            issuer: "Unknown",
            expiresAt: null,
            daysRemaining: null,
            error: "TLS check aborted",
            reason: "timeout"
          });
        };

        if (signal?.aborted) {
          abortSocket();
          return;
        }

        signal?.addEventListener("abort", abortSocket, { once: true });

        socket.setTimeout(SSL_TIMEOUT_MS, () => {
          socket.destroy();
          finish({
            valid: false,
            issuer: "Unknown",
            expiresAt: null,
            daysRemaining: null,
            error: "TLS handshake timed out",
            reason: "timeout"
          });
        });

        socket.on("error", (error) => {
          finish({
            valid: false,
            issuer: "Unknown",
            expiresAt: null,
            daysRemaining: null,
            error: error.message || "TLS handshake failed",
            reason: "network_error"
          });
        });
      }),
      signal
    );
  } catch (error) {
    return {
      valid: false,
      issuer: "Unknown",
      expiresAt: null,
      daysRemaining: null,
      error: error.message || "Invalid target",
      reason: error?.code === "ERR_TRUSTSCAN_ABORTED" || error?.name === "AbortError"
        ? "timeout"
        : "network_error"
    };
  }
};
