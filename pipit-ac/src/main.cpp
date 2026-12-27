// SPDX-License-Identifier: GPL-3.0-only
#include "controller.hpp"
#include <csignal>
#include <fcntl.h>
#include <net/if.h>
#include <poll.h>
#include <sys/ioctl.h>
#include <sys/stat.h>
#include <sys/un.h>
#include <sys/wait.h>
// JSON exceptions may include raw configuration tokens, including Wi-Fi keys.
const char *publicError(const exception &e) {
  return dynamic_cast<const J::exception *>(&e) ? "Invalid JSON data" : e.what();
}
volatile sig_atomic_t stopFlag = 0, reloadFlag = 0;
void signalHandler(int sig) {
  if (sig == SIGHUP)
    reloadFlag = 1;
  else
    stopFlag = 1;
}
struct FD {
  int n;
  explicit FD(int f) : n(f) {
    if (f < 0)
      throw runtime_error(strerror(errno));
  }
  ~FD() { close(n); }
  operator int() const { return n; }
  FD(const FD &) = delete;
};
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
J execJson(vector<string> args) {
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
    output = readAll(reader);
  } catch (...) {
    kill(pid, SIGKILL);
    waitpid(pid, &rc, 0);
    throw;
  }
  while (waitpid(pid, &rc, 0) < 0)
    if (errno != EINTR)
      throw runtime_error("Child failed");
  require(rc == 0, args[0] + " failed");
  return J::parse(output);
}
Config readConfig(string file, bool validate = false) {
  if (!file.empty())
    return Config(J::parse(ifstream(file)));
  J r = execJson({"ubus", "call", "uci", "get", R"({"config":"pipit"})"});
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
// Single-threaded local NDJSON stream. Never wait on a subscriber while
// processing CAPWAP. Drop lagging peers rather than skipping a transition.
struct Subscribers {
  struct Reader {
    unique_ptr<FD> fd;
    string pending;
    size_t offset = 0;
  };
  vector<Reader> readers;
  long heartbeat = nowSec();
  static string line(const J &j) {
    return j.dump(-1, ' ', false, J::error_handler_t::replace) + "\n";
  }
  void subscribe(int fd, Controller &ac) {
    require(readers.size() < 4, "Subscriber limit reached");
    J first = ac.associations();
    first["type"] = "snapshot";
    string data = line(first);
    require(data.size() <= (2u << 20), "Snapshot too large");
    readers.push_back({make_unique<FD>(fcntl(fd, F_DUPFD_CLOEXEC, 0)), move(data)});
  }
  void publish(const J &data) {
    if (readers.empty())
      return;
    string msg = line(data);
    for (auto it = readers.begin(); it != readers.end();) {
      if (it->pending.size() + msg.size() > (2u << 20))
        it = readers.erase(it);
      else {
        it->pending += msg;
        ++it;
      }
    }
  }
  void flush(const Controller &ac) {
    if (nowSec() - heartbeat >= 15) {
      heartbeat = nowSec();
      publish({{"type","heartbeat"},{"instance",ac.instance},{"sequence",ac.sequence}});
    }
    for (auto it = readers.begin(); it != readers.end();) {
      auto &r = *it;
      pollfd p{*r.fd, 0, 0};
      if (poll(&p, 1, 0) > 0 && (p.revents & (POLLHUP | POLLERR))) {
        it = readers.erase(it);
        continue;
      }
      if (!r.pending.empty()) {
        auto sent = send(*r.fd, r.pending.data()+r.offset, r.pending.size()-r.offset,
                         MSG_DONTWAIT | MSG_NOSIGNAL);
        if (sent > 0) {
          r.offset += size_t(sent);
          if (r.offset == r.pending.size()) {
            string().swap(r.pending);
            r.offset = 0;
          }
        } else if (!sent || (errno != EINTR && errno != EAGAIN && errno != EWOULDBLOCK)) {
          it = readers.erase(it);
          continue;
        }
      }
      ++it;
    }
  }
};

void timeout(int fd, int sec) {
  timeval t{sec, 0};
  for (int k : {SO_RCVTIMEO, SO_SNDTIMEO})
    check(setsockopt(fd, SOL_SOCKET, k, &t, sizeof t));
}
J client(vector<string> args, string path) {
  require(args.size(), "Expected action");
  if (args[0] == "list")
    return {{"status", J::object()},
            {"associations", J::object()},
            {"action", {{"action", ""}, {"identity", ""}, {"value", ""}}}};
  J r;
  if (args[0] == "call") {
    cin >> r;
    r["method"] = args.at(1) == "action" ? val(r, "action") : args.at(1);
  } else {
    args.resize(3);
    r = {{"method", args[0]}, {"identity", args[1]}, {"value", args[2]}};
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
          return J::parse(message);
        cout << message << endl;
        require(bool(cout), "Output closed");
        pos = end + 1;
      }
      data.erase(0, pos);
      require(data.size() <= (2u << 20), "Invalid association stream");
    }
  }
  shutdown(fd, SHUT_WR);
  return J::parse(readAll(fd));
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
  ac.publish = [&](J data) { streams.publish(data); };
  FD listener(socket(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC, 0));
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
  long tick = 0;
  cerr << "Pipit listening on " << cfg.device << " UDP 5246\n";
  while (!stopFlag) {
    try {
      if (reloadFlag) {
        reloadFlag = 0;
        try {
          ac.reload(readConfig(file));
          ac.configReload = {{"result", "accepted"}, {"time", nowSec()}};
        } catch (const exception &e) {
          ac.configReload = {{"result", "failed"}, {"time", nowSec()}};
          cerr << "Configuration reload failed: " << publicError(e) << "\n";
        }
      }
      if (tick != nowSec()) {
        tick = nowSec();
        ac.tick();
      }
      streams.flush(ac);
      pollfd fds[] = {{udp, POLLIN, 0}, {listener, POLLIN, 0},
                      {udp6 ? udp6->n : -1, POLLIN, 0}};
      int n = poll(fds, 3, 300);
      if (n < 0 && errno == EINTR)
        continue;
      check(n);
      if (fds[1].revents & POLLIN) {
        FD peer(accept4(listener, nullptr, nullptr, SOCK_CLOEXEC));
        timeout(peer, 2);
        try {
          string req;
          char c;
          while (req.size() < 16384 && read(peer, &c, 1) == 1 && c != '\n')
            req += c;
          auto request = J::parse(req);
          if (val(request,"method") == "watch")
            streams.subscribe(peer, ac);
          else
            sendJson(peer, ac.call(request));
        } catch (const exception &e) {
          sendJson(peer, {{"error", publicError(e)}});
        }
      }
      for (int i : {0, 2}) {
        if (!(fds[i].revents & POLLIN)) continue;
        sockaddr_storage from{};
        socklen_t len = sizeof from;
        char b[65536];
        int size = recvfrom(fds[i].fd, b, sizeof b, 0, (sockaddr *)&from, &len);
        if (size > 0)
          ac.packet(fds[i].fd, ctx.get(), string(b, size), from);
      }
    } catch (const exception &e) {
      static long logged = -1;
      if (logged != tick) {
        logged = tick;
        cerr << publicError(e) << "\n";
      }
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
  require(client && SSL_CTX_set_min_proto_version(client.get(), DTLS1_2_VERSION) &&
              SSL_CTX_set_max_proto_version(client.get(), DTLS1_2_VERSION) &&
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
      auto out = client(args, path);
      cout << out.dump() << endl;
      return !rpc && out.contains("error");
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
