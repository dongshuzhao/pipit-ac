// SPDX-License-Identifier: GPL-3.0-only
#pragma once
#include "protocol.hpp"
#include <chrono>
#include <openssl/sslerr.h>

// DTLS 1.0 is disabled at OpenSSL 3's default security level. Older APs also
// offer RSA/SHA1 suites such as AES256-SHA, so 1.0 mode lowers the level.
inline void configureDtlsContext(SSL_CTX *ctx, const string &version) {
  require(version == "1.0" || version == "1.2", "Invalid DTLS version");
  int proto = version == "1.2" ? DTLS1_2_VERSION : DTLS1_VERSION;
  require(SSL_CTX_set_min_proto_version(ctx, proto) &&
              SSL_CTX_set_max_proto_version(ctx, proto),
          "Unable to configure DTLS protocol version");
  if (version == "1.0") {
    SSL_CTX_set_security_level(ctx, 0);
    require(SSL_CTX_set_cipher_list(ctx, "DEFAULT@SECLEVEL=0"),
            "Unable to configure DTLS 1.0 cipher suites");
    // OpenSSL 3 DTLS 1.0 treats an Encrypt-then-MAC failure as fatal, which
    // drops a live session when a delayed record from a previous epoch arrives.
    // Older APs use MAC-then-encrypt suites such as AES256-SHA.
    SSL_CTX_set_options(ctx, SSL_OP_NO_ENCRYPT_THEN_MAC);
  }
}

// No OpenSSL error strings, peer identities or handshake bodies cross the API.
struct Handshake {
  using Clock = chrono::steady_clock;
  Clock::time_point start = Clock::now(), end{};
  const char *stage = "client_hello", *failure = nullptr;
  unsigned offered = 0, retransmits = 0;
  int alert = -1;
  bool incoming = false, complete = false, waitingForCookie = false;

  static void observe(int write, int, int type, const void *buf, size_t n,
                      SSL *, void *arg) noexcept {
    auto &h = *static_cast<Handshake *>(arg);
    if (!n || h.complete || h.failure)
      return;
    auto b = static_cast<const unsigned char *>(buf);
    if (type == SSL3_RT_ALERT && n == 2) {
      h.incoming = !write;
      h.alert = b[1];
    }
    if (type != SSL3_RT_HANDSHAKE)
      return;
    switch (b[0]) {
    case SSL3_MT_CLIENT_HELLO:
      if (!write && n >= 14) {
        h.offered = unsigned(b[12]) * 256 + b[13];
        h.stage = "client_hello";
      }
      break;
    case DTLS1_MT_HELLO_VERIFY_REQUEST:
      if (write) {
        h.stage = "cookie";
        h.waitingForCookie = true;
      }
      break;
    case SSL3_MT_SERVER_HELLO:
      if (write) {
        h.stage = "server_hello";
        h.waitingForCookie = false;
      }
      break;
    case SSL3_MT_CERTIFICATE:
      if (write) h.stage = "certificate";
      break;
    case SSL3_MT_CLIENT_KEY_EXCHANGE:
      if (!write) h.stage = "key_exchange";
      break;
    case SSL3_MT_FINISHED:
      h.stage = "finished";
      break;
    }
  }
  void attach(SSL *s) {
    SSL_set_msg_callback(s, observe);
    SSL_set_msg_callback_arg(s, this);
  }
  const char *reason(unsigned long err) const {
    if (alert == SSL_AD_PROTOCOL_VERSION) return "protocol_version";
    if (alert == SSL_AD_UNKNOWN_CA || alert == SSL_AD_NO_CERTIFICATE ||
        (alert >= SSL_AD_BAD_CERTIFICATE && alert <= SSL_AD_CERTIFICATE_UNKNOWN))
      return "certificate";
    if (incoming && alert >= 0) return "peer_alert";
    if (ERR_GET_LIB(err) == ERR_LIB_SSL) {
      switch (ERR_GET_REASON(err)) {
      case SSL_R_NO_PROTOCOLS_AVAILABLE: return "no_protocols";
      case SSL_R_UNSUPPORTED_PROTOCOL:
      case SSL_R_VERSION_TOO_LOW:
      case SSL_R_VERSION_TOO_HIGH:
      case SSL_R_WRONG_VERSION_NUMBER: return "protocol_version";
      case SSL_R_NO_SHARED_CIPHER: return "no_shared_cipher";
      case SSL_R_NO_SUITABLE_SIGNATURE_ALGORITHM: return "signature";
      case SSL_R_CERTIFICATE_VERIFY_FAILED: return "certificate";
      case SSL_R_COOKIE_MISMATCH: return "cookie";
      case SSL_R_READ_TIMEOUT_EXPIRED: return "timeout";
      }
    }
    return "handshake";
  }
  void finish(const char *error = nullptr) {
    if (complete || failure) return;
    end = Clock::now();
    failure = error;
    complete = !error;
  }
  J status() const {
    auto until = complete || failure ? end : Clock::now();
    J d = {{"state", complete ? "established" : failure ? "failed" : "pending"},
           {"stage", stage}, {"retransmits", retransmits},
           {"elapsed_ms", chrono::duration_cast<chrono::milliseconds>(until - start).count()}};
    if (offered == DTLS1_VERSION) d["client_version"] = "DTLSv1.0";
    if (offered == DTLS1_2_VERSION) d["client_version"] = "DTLSv1.2";
    if (failure) d["reason"] = failure;
    if (alert >= 0) {
      d["alert"] = alert;
      d["alert_from"] = incoming ? "ap" : "controller";
    }
    return d;
  }
};
