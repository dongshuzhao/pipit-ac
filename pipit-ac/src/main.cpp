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
Config readConfig(string file) {
  if (!file.empty())
    return Config(J::parse(ifstream(file)));
  J r = execJson({"ubus", "call", "uci", "get", R"({"config":"pipit"})"});
  return Config(r.at("values"));
}
J firmware(J info) {
  auto model = val(info, "model"), hw = val(info, "hardware");
  require(!model.empty() && !hw.empty(), "Model and hardware version required");
  string prefix = model + " V" + hw + "升级软件", title = "No matching package";
  array<int, 3> best{};
  for (int p = 1; p <= 3; p++) {
    J query = {{"crossFilter", J::array()},
               {"formats", {"zip", "rar"}},
               {"productClassIds", nullptr},
               {"pageIndex", p},
               {"pageSize", 24},
               {"sortOrder", "DEFAULT"},
               {"orderDirection", "DESC"},
               {"isMaterial", true},
               {"keyword", model.substr(0, model.find("-PoE"))},
               {"tagIds", nullptr}};
    auto result = execJson(
        {"curl", "-q", "-fsS", "--max-time", "3", "--max-filesize", "2097152",
         "-H", "Content-Type: application/json", "-e",
         "https://resource.tp-link.com.cn/", "--data-raw", query.dump(),
         "https://resource.tp-link.com.cn/api/v1/material-center/search"});
    auto &items = result.at("result").at("collection");
    for (auto &entry : items) {
      string t = val(entry, "title");
      if (val(entry, "softwareType") != "UPGRADE_SOFT" ||
          t.rfind(prefix, 0) != 0 || t.size() <= prefix.size() + 9)
        continue;
      array<int, 3> v{};
      char a, b;
      istringstream in(t.substr(prefix.size() + 9));
      if (in >> v[0] >> a >> v[1] >> b >> v[2] && a == '.' && b == '.' &&
          v > best) {
        best = v;
        title = t;
      }
    }
    if (items.size() < 24)
      break;
  }
  info["latest"] = title;
  return info;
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
  sendJson(fd, r);
  shutdown(fd, SHUT_WR);
  auto result = J::parse(readAll(fd));
  if (r["method"] == "firmware" && !result.contains("error"))
    return firmware(result);
  return result;
}
void serve(Config cfg, string file, string dir, string path) {
  fs::create_directories(dir);
  fs::create_directories(fs::path(path).parent_path());
  FD udp(socket(AF_INET, SOCK_DGRAM | SOCK_CLOEXEC, 0));
  ifreq iface{};
  strcpy(iface.ifr_name, cfg.device.c_str());
  check(ioctl(udp, SIOCGIFADDR, &iface));
  auto addr = reinterpret_cast<sockaddr_in *>(&iface.ifr_addr)->sin_addr;
  check(setsockopt(udp, SOL_SOCKET, SO_BINDTODEVICE, cfg.device.c_str(),
                   cfg.device.size() + 1));
  sockaddr_in bindAddr{};
  bindAddr.sin_family = AF_INET;
  bindAddr.sin_port = htons(5246);
  check(::bind(udp, (sockaddr *)&bindAddr, sizeof bindAddr));
  auto ctx = serverContext(dir);
  Controller ac(cfg, dir + "/native.json", string((char *)&addr, 4));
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
        ac.reload(readConfig(file));
      }
      if (tick != nowSec()) {
        tick = nowSec();
        ac.tick();
      }
      pollfd fds[] = {{udp, POLLIN, 0}, {listener, POLLIN, 0}};
      int n = poll(fds, 2, 300);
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
          sendJson(peer, ac.call(J::parse(req)));
        } catch (const exception &e) {
          sendJson(peer, {{"error", publicError(e)}});
        }
      }
      if (fds[0].revents & POLLIN) {
        sockaddr_in from{};
        socklen_t len = sizeof from;
        char b[65536];
        int size = recvfrom(udp, b, sizeof b, 0, (sockaddr *)&from, &len);
        if (size > 0)
          ac.packet(udp, ctx.get(), string(b, size), from);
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
  ac.save();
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
      auto out = client(args, path);
      cout << out.dump() << endl;
      return !rpc && out.contains("error");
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
    auto cfg = readConfig(file);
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
