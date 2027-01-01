// SPDX-License-Identifier: GPL-3.0-only
#pragma once
#include "controller.hpp"

// Use a real Session with both halves of DTLS connected by memory BIOs.
// After handshake, inspect the production queue before encryption. The
// invalid fd discards the datagrams. Native tests cover UDP transport.
inline Session &connectAP(Controller &ac, const string &id) {
  static auto server = serverContext("", true);
  static Context client(SSL_CTX_new(DTLS_client_method()), SSL_CTX_free);
  require(bool(client), "client context");
  static const bool configured = [] {
    configureDtlsContext(client.get(), "1.0");
    return true;
  }();
  require(configured, "client DTLS version");
  auto &a = ac.aps.at(id);
  a.session = make_unique<Session>(server.get(), -1, sockaddr_storage{});
  auto &s = *a.session;
  unique_ptr<SSL, decltype(&SSL_free)> peer(SSL_new(client.get()), SSL_free);
  require(bool(peer), "peer");
  SSL_set_connect_state(peer.get());
  SSL_set_options(peer.get(), SSL_OP_NO_QUERY_MTU);
  SSL_set_mtu(peer.get(), 1440);
  SSL_set_bio(peer.get(), BIO_new(BIO_s_mem()), BIO_new(BIO_s_mem()));
  for (int i = 0; i < 32; ++i) {
    SSL *src = i % 2 ? s.ssl.get() : peer.get();
    SSL *dst = i % 2 ? peer.get() : s.ssl.get();
    ERR_clear_error();
    int rc = SSL_do_handshake(src);
    int err = SSL_get_error(src, rc);
    require(rc == 1 || err == SSL_ERROR_WANT_READ || err == SSL_ERROR_WANT_WRITE,
            "memory handshake");
    char buf[4096];
    while ((rc = BIO_read(SSL_get_wbio(src), buf, sizeof buf)) > 0)
      require(BIO_write(SSL_get_rbio(dst), buf, rc) == rc, "BIO transfer");
    if (s.ready() && SSL_is_init_finished(peer.get())) {
      s.handshake.finish();
      return s;
    }
  }
  throw runtime_error("handshake iteration limit");
}
