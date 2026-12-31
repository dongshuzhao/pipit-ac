// SPDX-License-Identifier: GPL-3.0-only
#include "control.hpp"
#include <csignal>
#include <net/if.h>
#include <sys/ioctl.h>
#include <sys/stat.h>
#include <sys/un.h>
#include <sys/wait.h>
volatile sig_atomic_t stopFlag = 0, reloadFlag = 0;
void signalHandler(int sig) {
  if (sig == SIGHUP)
    reloadFlag = 1;
  else
    stopFlag = 1;
}
void check(int r) {
  if (r < 0)
    throw runtime_error(strerror(errno));
}
string readAll(int fd, size_t max = 1 << 22) {
  string s;
  char b[8192];
  while (true) {
    int n = read(fd, b, sizeof b);
    if (n < 0 && errno == EINTR)
      continue;
    check(n);
    if (!n)
      break;
    s.append(b, n);
    require(s.size() <= max, "Response too large");
  }
  return s;
}
string execOutput(vector<string> args, size_t limit = 1 << 22) {
  int ends[2];
  check(pipe2(ends, O_CLOEXEC));
  FD reader(ends[0]);
  pid_t pid = fork();
  check(pid);
  if (!pid) {
    dup2(ends[1], STDOUT_FILENO);
    vector<char *> a;
    for (auto &s : args)
      a.push_back(s.data());
    a.push_back(nullptr);
    execvp(a[0], a.data());
    _exit(127);
  }
  close(ends[1]);
  int rc = 0;
  string output;
  try {
    output = readAll(reader, limit);
  } catch (...) {
    kill(pid, SIGKILL);
    waitpid(pid, &rc, 0);
    throw;
  }
  while (waitpid(pid, &rc, 0) < 0)
    if (errno != EINTR)
      throw runtime_error("Child failed");
  require(rc == 0, args[0] + " failed");
  return output;
}
Config readConfig(string file, bool validate = false) {
  if (!file.empty())
    return Config(J::parse(ifstream(file)));
  J r = J::parse(execOutput({"ubus", "call", "uci", "get", R"({"config":"pipit"})"}));
  auto &rows = r.at("values");
  // The OpenWrt service resolves netifd networks before launching the daemon.
  for (auto &row : rows) {
    if (val(row, ".type") != "controller" || val(row, "network").empty())
      continue;
    const char *device = getenv("PIPIT_DEVICE");
    const char *address = getenv("PIPIT_IPV4");
    require(validate || (device && *device && address && *address),
            "Start the logical network through the OpenWrt service");
    // Syntax checking works while the logical network is down.
    row["interface"] = device && *device ? device : "br-lan";
  }
  return Config(rows);
}
sockaddr_un local(string path) {
  sockaddr_un a{};
  a.sun_family = AF_UNIX;
  require(path.size() < sizeof a.sun_path, "Socket path too long");
  strcpy(a.sun_path, path.c_str());
  return a;
}
void sendJson(int fd, J data) {
  string s = data.dump(-1, ' ', false, J::error_handler_t::replace) + "\n";
  for (size_t i = 0; i < s.size();) {
    int n = send(fd, s.data() + i, s.size() - i, MSG_NOSIGNAL);
    require(n > 0, "Socket write failed");
    i += n;
  }
}
void timeout(int fd, int sec) {
  timeval t{sec, 0};
  for (int k : {SO_RCVTIMEO, SO_SNDTIMEO})
    check(setsockopt(fd, SOL_SOCKET, k, &t, sizeof t));
}
int client(vector<string> args, string path, bool rpc) {
  auto output = [rpc](const J &out) {
    cout << out.dump() << endl;
    return !rpc && out.contains("error");
  };
  require(args.size(), "Expected action");
  if (args[0] == "list")
    return output({{"status", J::object()},
            {"associations", J::object()},
            {"events", {{"limit", 0}, {"cursor", ""}}},
            {"activity", {{"identity", ""}}},
            {"batch_review", {{"value", ""}}},
            {"port_preview", {{"identity", ""}, {"value", ""}}},
            {"action", {{"action", ""}, {"identity", ""}, {"value", ""}}}});
  J r;
  if (args[0] == "call") {
    cin >> r;
    if ((args.at(1) == "events" || args.at(1) == "activity") && r.is_object())
      r.erase("ubus_rpc_session");
    r["method"] = args.at(1) == "action" ? val(r, "action") : args.at(1);
    require(args[1] != "action" || val(r, "method") != "events", "Use the events method");
    require(args[1] != "action" || val(r, "method") != "activity", "Use the activity method");
    require(args[1] != "action" || val(r, "method") != "port_preview", "Use the port_preview method");
    require(args[1] != "action" || val(r, "method") != "batch_review", "Use the batch_review method");
  } else if (args[0] == "batch_review") {
    require(!rpc && args.size() == 1, "Usage: pipit-ctl batch_review < review.json");
    r = {{"method", "batch_review"}, {"value", readAll(STDIN_FILENO, 14336)}};
  } else if (args[0] == "port_preview") {
    require(!rpc, "CLI only");
    string draft;
    if (args.size() == 2)
      draft = readAll(STDIN_FILENO, ethernet::draftLimit);
    else if (args.size() == 4 && args[2] == "--config") {
      FD file(open(args[3].c_str(), O_RDONLY | O_CLOEXEC));
      draft = readAll(file, ethernet::draftLimit);
    } else if (args.size() == 3 && args[2] == "--uci") {
      // Optional, separate input only. Never load, save or apply these
      // sections as part of the controller's service configuration.
      draft = execOutput({"ubus", "call", "uci", "get", R"({"config":"pipit_preview"})"},
                         ethernet::draftLimit);
    } else
      throw runtime_error("Usage: pipit-ctl port_preview AP [--config FILE | --uci]");
    r = {{"method", "port_preview"}, {"identity", args[1]}, {"value", move(draft)}};
  } else if (args[0] == "activity") {
    require(args.size() == 2, "Usage: pipit-ctl activity AP");
    r = {{"method", "activity"}, {"identity", args[1]}};
  } else if (args[0] == "events") {
    require(args.size() <= 3, "Usage: pipit-ctl events [LIMIT [CURSOR]]");
    r = {{"method", "events"}};
    if (args.size() > 1) r["limit"] = number(args[1], 1, EventJournal::pageLimit);
    if (args.size() > 2) r["cursor"] = args[2];
  } else if (args[0] == "group_create") {
    require(args.size() == 2, "Usage: pipit-ctl group_create NAME");
    r = {{"method", args[0]}, {"identity", ""}, {"value", args[1]}};
  } else {
    if (args[0] == "group_move" || args[0] == "group_rename" || args[0] == "group_delete")
      require(args.size() == 3, "Expected identity and value");
    args.resize(3);
    r = {{"method", args[0]}, {"identity", args[1]}, {"value", args[2]}};
  }
  if (val(r, "method") == "batch_review") {
    try {
      auto draft = ethernet::document(r.at("value").get<string>(), 14336, 7);
      r = {{"method", "batch_review"}, {"draft", move(draft)}};
    } catch (const exception &) {
      return output({{"error", "Invalid batch review or limit exceeded"}});
    }
  }
  if (val(r, "method") == "port_preview") {
    const auto id = val(r, "identity");
    if (ethernet::isExample(id)) return output(ethernet::example(id, val(r, "value")));
  }
  FD fd(socket(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC, 0));
  auto a = local(path);
  timeout(fd, 5);
  check(connect(fd, (sockaddr *)&a, sizeof a));
  const bool watch = args[0] == "watch";
  require(watch || val(r,"method") != "watch", "Use pipit-ctl watch");
  sendJson(fd, r);
  if (watch) {
    timeout(fd, 35);
    char buf[8192];
    string data;
    for (;;) {
      ssize_t n = read(fd, buf, sizeof buf);
      if (n < 0 && errno == EINTR)
        continue;
      require(n > 0, "Association stream ended");
      data.append(buf, n);
      size_t pos = 0, end;
      while ((end = data.find('\n', pos)) != string::npos) {
        auto message = data.substr(pos, end-pos);
        if (message.compare(0, 9, "{\"error\":") == 0)
          return output(J::parse(message));
        cout << message << endl;
        require(bool(cout), "Output closed");
        pos = end + 1;
      }
      data.erase(0, pos);
      require(data.size() <= (2u << 20), "Invalid association stream");
    }
  }
  shutdown(fd, SHUT_WR);
  // A large snapshot can take longer than a normal action on a slow CPU.
  if (val(r,"method") == "status") timeout(fd, 10);
  const bool events = val(r,"method") == "events";
  auto reply = readAll(fd, events ? EventJournal::maxPageBytes : ControlPeers::limit);
  require(!reply.empty() && reply.back() == '\n', "Incomplete controller response");
  // Validate streamed arrays without allocating a second tree in the
  // CLI or rpcd helper process. Errors still go through output().
  if ((val(r,"method") == "status" && reply.rfind("{\"devices\":[", 0) == 0) ||
      (events && reply.rfind("{\"events\":[", 0) == 0)) {
    require(reply.find('\0') == string::npos && J::accept(reply), "Invalid controller response");
    cout << reply;
    return 0;
  }
  return output(J::parse(reply));
}
void serve(Config cfg, string file, string dir, string path) {
  fs::create_directories(dir);
  fs::create_directories(fs::path(path).parent_path());
  FD udp(socket(AF_INET, SOCK_DGRAM | SOCK_CLOEXEC, 0));
  in_addr addr{};
  const char *configuredAddress = file.empty() ? getenv("PIPIT_IPV4") : nullptr;
  if (configuredAddress && *configuredAddress) {
    require(inet_pton(AF_INET, configuredAddress, &addr) == 1 &&
                addr.s_addr != INADDR_ANY,
            "Invalid management IPv4 address");
  } else {
    ifreq iface{};
    strcpy(iface.ifr_name, cfg.device.c_str());
    check(ioctl(udp, SIOCGIFADDR, &iface));
    addr = reinterpret_cast<sockaddr_in *>(&iface.ifr_addr)->sin_addr;
  }
  check(setsockopt(udp, SOL_SOCKET, SO_BINDTODEVICE, cfg.device.c_str(),
                   cfg.device.size() + 1));
  sockaddr_in bindAddr{};
  bindAddr.sin_family = AF_INET;
  bindAddr.sin_port = htons(5246);
  check(::bind(udp, (sockaddr *)&bindAddr, sizeof bindAddr));
  // Optional unicast transport. Existing AP profiles still advertise IPv4.
  unique_ptr<FD> udp6;
  if (cfg.ipv6) {
    udp6 = make_unique<FD>(socket(AF_INET6, SOCK_DGRAM | SOCK_CLOEXEC, 0));
    int one = 1;
    check(setsockopt(*udp6, IPPROTO_IPV6, IPV6_V6ONLY, &one, sizeof one));
    check(setsockopt(*udp6, SOL_SOCKET, SO_BINDTODEVICE, cfg.device.c_str(),
                     cfg.device.size() + 1));
    sockaddr_in6 local6{};
    local6.sin6_family = AF_INET6;
    local6.sin6_port = htons(5246);
    check(::bind(*udp6, (sockaddr *)&local6, sizeof local6));
  }
  auto ctx = serverContext(dir);
  Controller ac(cfg, dir + "/native.json", string((char *)&addr, 4));
  Subscribers streams;
  ControlPeers controls;
  ac.publish = [&](J data) { streams.publish(data); };
  FD listener(socket(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC | SOCK_NONBLOCK, 0));
  auto a = local(path);
  struct stat st{};
  if (lstat(path.c_str(), &st) == 0) {
    require(S_ISSOCK(st.st_mode), "Control path occupied");
    check(unlink(path.c_str()));
  }
  check(::bind(listener, (sockaddr *)&a, sizeof a));
  check(listen(listener, 8));
  for (int s : {SIGINT, SIGTERM, SIGHUP})
    signal(s, signalHandler);
  long tick = 0, logged = -1;
  auto reportError = [&](const exception &e) {
    if (logged != tick) {
      logged = tick;
      cerr << publicError(e) << "\n";
    }
  };
  cerr << "Pipit listening on " << cfg.device << " UDP 5246\n";
  while (!stopFlag) {
    try {
      if (reloadFlag) {
        reloadFlag = 0;
        try {
          ac.reload(readConfig(file));
          ac.configReload = {{"result", "accepted"}, {"time", nowSec()}};
          ac.journal.add(EventJournal::Reloaded);
        } catch (const exception &e) {
          ac.configReload = {{"result", "failed"}, {"time", nowSec()}};
          ac.journal.add(EventJournal::ReloadFailed);
          cerr << "Configuration reload failed: " << publicError(e) << "\n";
        }
      }
      if (tick != nowSec()) {
        tick = nowSec();
        ac.tick();
      }
      streams.flush(ac);
      vector<pollfd> fds = {{udp, POLLIN, 0}, {listener, POLLIN, 0},
                      {udp6 ? udp6->n : -1, POLLIN, 0}};
      controls.prepare(fds);
      for (auto &reader : streams.readers)
        if (!reader.pending.empty()) fds.push_back({*reader.fd, POLLOUT, 0});
      int n = poll(fds.data(), fds.size(), 300);
      if (n < 0 && errno == EINTR)
        continue;
      check(n);
      // Bound each family's turn so a UDP backlog cannot starve local
      // actions. Isolate malformed packets from the rest of the poll set.
      for (int i : {0, 2}) {
        if (!(fds[i].revents & POLLIN)) continue;
        for (int burst = 0; burst < 4; ++burst) {
          sockaddr_storage from{};
          socklen_t len = sizeof from;
          char b[65536];
          int size = recvfrom(fds[i].fd, b, sizeof b, MSG_DONTWAIT, (sockaddr *)&from, &len);
          if (size < 0) break;
          try {
            if (size) ac.packet(fds[i].fd, ctx.get(), string(b, size), from);
          } catch (const exception &e) {
            reportError(e);
          }
        }
      }
      controls.service(fds.data()+3, ac, streams);
      if (fds[1].revents & POLLIN) {
        for (int i = 0; i < 8; ++i) {
          int fd = accept4(listener, nullptr, nullptr, SOCK_CLOEXEC);
          if (fd < 0 && (errno == EAGAIN || errno == EWOULDBLOCK)) break;
          controls.acceptPeer(fd);
        }
      }
    } catch (const exception &e) {
      reportError(e);
    }
  }
  unlink(path.c_str());
  ac.history.flush(true);
  ac.save();
}
// Exercise this binary's own DTLS implementation without network or state I/O.
J checkDtls() {
  auto server = serverContext("", true);
  Context client(SSL_CTX_new(DTLS_client_method()), SSL_CTX_free);
  require(client && SSL_CTX_set_min_proto_version(client.get(), DTLS1_VERSION) &&
              SSL_CTX_set_max_proto_version(client.get(), DTLS1_VERSION) &&
              SSL_CTX_set_cipher_list(client.get(), "DEFAULT@SECLEVEL=0") &&
              X509_STORE_add_cert(SSL_CTX_get_cert_store(client.get()),
                                  SSL_CTX_get0_certificate(server.get())),
          "DTLS self-test client setup failed");
  SSL_CTX_set_verify(client.get(), SSL_VERIFY_PEER, nullptr);
  unsigned char cookie[16];
  Handshake trace;
  unique_ptr<SSL, decltype(&SSL_free)> ac(SSL_new(server.get()), SSL_free),
      ap(SSL_new(client.get()), SSL_free);
  require(ac && ap && RAND_bytes(cookie, sizeof cookie) == 1, "DTLS setup failed");
  trace.attach(ac.get());
  SSL_set_app_data(ac.get(), cookie);
  SSL_set_options(ac.get(), SSL_OP_COOKIE_EXCHANGE);
  SSL_set_accept_state(ac.get());
  SSL_set_connect_state(ap.get());
  for (auto *s : {ac.get(), ap.get()}) {
    SSL_set_options(s, SSL_OP_NO_QUERY_MTU);
    SSL_set_mtu(s, 1440);
    SSL_set_bio(s, BIO_new(BIO_s_mem()), BIO_new(BIO_s_mem()));
    require(SSL_get_rbio(s) && SSL_get_wbio(s), "DTLS self-test buffer failed");
  }
  for (int round = 0; round < 32; ++round) {
    SSL *src = round % 2 ? ac.get() : ap.get();
    SSL *dst = round % 2 ? ap.get() : ac.get();
    ERR_clear_error();
    int n = SSL_do_handshake(src);
    int error = SSL_get_error(src, n);
    if (n != 1 && error != SSL_ERROR_WANT_READ && error != SSL_ERROR_WANT_WRITE) {
      trace.finish(trace.reason(ERR_peek_last_error()));
      return trace.status();
    }
    if (SSL_is_init_finished(ac.get()) && SSL_is_init_finished(ap.get())) {
      trace.finish();
      auto result = trace.status();
      result["version"] = SSL_get_version(ac.get());
      result["cipher"] = SSL_get_cipher_name(ac.get());
      return result;
    }
    char buffer[4096];
    while ((n = BIO_read(SSL_get_wbio(src), buffer, sizeof buffer)) > 0)
      require(BIO_write(SSL_get_rbio(dst), buffer, n) == n, "DTLS self-test transfer failed");
  }
  trace.finish("timeout");
  return trace.status();
}
int main(int argc, char **argv) {
  umask(0077);
  string name = fs::path(argv[0]).filename(),
         path = getenv("PIPIT_SOCKET") ? getenv("PIPIT_SOCKET")
                                      : "/var/run/pipit/control";
  vector<string> args(argv + 1, argv + argc);
  bool rpc = name == "pipit";
  try {
    if (rpc || name == "pipit-ctl" || (!args.empty() && args.front() == "ctl")) {
      if (!args.empty() && args.front() == "ctl")
        args.erase(args.begin());
      require(!rpc || args.empty() || args[0] != "watch", "CLI only");
      return client(args, path, rpc);
    }
    if (args == vector<string>{"--check-dtls"}) {
      auto result = checkDtls();
      cout << result.dump() << endl;
      return result.at("state") != "established";
    }
    string file, dir = "/etc/pipit";
    bool validate = false, uci = false;
    for (size_t i = 0; i < args.size(); i++) {
      string k = args[i];
      if (k == "--uci")
        uci = true;
      else if (k == "--check")
        validate = true;
      else if (k == "--config")
        file = args.at(++i);
      else if (k == "--state")
        dir = args.at(++i);
      else if (k == "--socket")
        path = args.at(++i);
      else
        throw runtime_error("Unknown argument");
    }
    require(uci == file.empty(), "Use --uci or --config FILE");
    auto cfg = readConfig(file, validate);
    if (!validate)
      serve(cfg, file, dir, path);
  } catch (const exception &e) {
    if (rpc) {
      cout << J{{"error", publicError(e)}}.dump() << endl;
      return 0;
    }
    cerr << publicError(e) << endl;
    return 1;
  }
}
