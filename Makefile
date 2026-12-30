CXX ?= c++
CXXFLAGS ?= -Os -Wall -Wextra
LDLIBS := -lssl -lcrypto -llzma
SRC := pipit-ac/src
BIN ?= build/pipit-ac

$(BIN): $(SRC)/main.cpp Makefile $(wildcard $(SRC)/*.hpp)
	mkdir -p $(dir $@)
	$(CXX) $(CPPFLAGS) -I$(SRC)/vendor -std=c++17 $(CXXFLAGS) -ffunction-sections -fdata-sections $< -o $@ $(LDFLAGS) -Wl,--gc-sections $(LDLIBS)

.PHONY: static test
PKG_CONFIG ?= pkg-config
STATIC_LIBS = $(shell $(PKG_CONFIG) --static --libs openssl liblzma 2>/dev/null || echo "$(LDLIBS)")
static:
	@$(CXX) -dumpmachine | grep -q musl || { echo "Use a musl C++ toolchain for static builds (see docs/build.md)" >&2; exit 1; }
	mkdir -p $(dir $(BIN))
	$(MAKE) LDFLAGS="$(LDFLAGS) -static -s -Wl,-Map,$(BIN)-static.map" BIN=$(BIN)-static LDLIBS="$(STATIC_LIBS)"

test: $(BIN) test-roaming test-ports test-groups test-batch test-activity
	node tests/view.js $(RUNNER) $(BIN)
	node tests/lab.js
	sh tests/openwrt-init.sh
	@set -e; for mode in probe legacy modern; do \
	  PIPIT_TEST_DRIVER=$$mode node tests/native.js $(RUNNER) $(BIN); \
	done
	PIPIT_TEST_IPV6=1 PIPIT_TEST_DRIVER=probe node tests/native.js $(RUNNER) $(BIN)

.PHONY: source
source:
	tools/source.sh

# Offline Ethernet and roaming scenarios and optional recovery and churn matrices.
.PHONY: test-recovery test-churn test-roaming test-ports test-port-recovery test-groups test-batch test-activity
$(BIN)-recovery: tests/recovery.cpp tests/activity.hpp tests/batch.hpp tests/churn.hpp tests/ethernet.hpp tests/grouping.hpp tests/memory-peer.hpp tests/roaming.hpp tools/port-rehearsal.hpp $(wildcard $(SRC)/*.hpp)
	mkdir -p $(dir $@)
	$(CXX) $(CPPFLAGS) -I$(SRC) -I$(SRC)/vendor -std=c++17 $(CXXFLAGS) -O0 -ffunction-sections -fdata-sections $< -o $@ $(LDFLAGS) -Wl,--gc-sections $(LDLIBS)

test-port-recovery: $(BIN)-recovery
	timeout -k 5s 30s $(RUNNER) $< --ports
	timeout -k 5s 60s node tests/port-recovery.js $(RUNNER) $<

test-ports: $(BIN) test-port-recovery
	timeout -k 5s 60s node tests/ports.js $(RUNNER) $(BIN)

test-groups test-batch test-activity: $(BIN)-recovery
	@set -eu; dir=$$(mktemp -d); trap 'rm -rf "$$dir"' EXIT; \
	  timeout -k 5s 60s $(RUNNER) $< "$$dir" $(patsubst test-%,%,$@)

test-recovery test-churn: $(BIN)-recovery
	@set -eu; dir=$$(mktemp -d); trap 'rm -rf "$$dir"' EXIT; \
	  timeout -k 5s 120s $(RUNNER) $< "$$dir" $(if $(filter test-churn,$@),churn)

test-roaming: $(BIN)-recovery
	@set -eu; dir=$$(mktemp -d); trap 'rm -rf "$$dir"' EXIT; \
	  timeout -k 5s 60s node tests/roaming.js $(RUNNER) $< "$$dir"

# Optional Linux status workload. Each scale uses a fresh process.
.PHONY: test-metrics
$(BIN)-metrics: tests/metrics.cpp tests/memory-peer.hpp $(wildcard $(SRC)/*.hpp)
	mkdir -p $(dir $@)
	$(CXX) $(CPPFLAGS) -I$(SRC) -I$(SRC)/vendor -std=c++17 $(CXXFLAGS) -ffunction-sections -fdata-sections $< -o $@ $(LDFLAGS) -Wl,--gc-sections $(LDLIBS)

test-metrics: $(BIN)-metrics
	@set -eu; dir=$$(mktemp -d); trap 'rm -rf "$$dir"' EXIT; \
	  for rows in 128 1024 4096; do timeout -k 5s 90s $(RUNNER) $< "$$dir" $$rows; done

# Bounded loopback latency comparison with the running controller.
.PHONY: test-poll
test-poll: $(BIN)
	PIPIT_TEST_POLL=1 PIPIT_TEST_DRIVER=modern timeout -k 5s 160s node tests/native.js $(RUNNER) $(BIN)
