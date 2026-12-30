include $(TOPDIR)/rules.mk

PKG_NAME:=pipit-ac
PKG_VERSION:=0.1.0
PKG_RELEASE:=36
PKG_LICENSE:=GPL-3.0-only AND MIT AND Apache-2.0
PIPIT_BUNDLE_RUNTIME?=0
PIPIT_DEPS:=+libstdcpp +liblzma
PIPIT_RUNTIME_LIBS:=-llzma
ifeq ($(PIPIT_BUNDLE_RUNTIME),1)
  PKG_BUILD_DEPENDS:=xz
  PKG_LICENSE+=AND 0BSD AND (GPL-3.0-or-later WITH GCC-exception-3.1)
  PIPIT_DEPS:=+libgcc
  PIPIT_RUNTIME_LIBS:=-static-libstdc++ $(STAGING_DIR)/usr/lib/liblzma.a
endif
include $(INCLUDE_DIR)/package.mk

define Package/pipit-ac
  SECTION:=net
  CATEGORY:=Network
  TITLE:=Pipit standalone access point controller
  DEPENDS:=$(PIPIT_DEPS) +libopenssl +@OPENSSL_WITH_DTLS +rpcd +ubus +jsonfilter
endef

define Package/pipit-ac/conffiles
/etc/config/pipit
endef

# SDK releases must also work when the installed libssl omits DTLS.
# Resolve public crypto symbols dynamically before pulling private helpers.
PIPIT_TLS_LIBS:=-lssl -lcrypto
ifeq ($(PIPIT_BUNDLE_DTLS),1)
  PIPIT_TLS_LIBS:=$(STAGING_DIR)/usr/lib/libssl.a -lcrypto $(STAGING_DIR)/usr/lib/libcrypto.a
endif

define Build/Compile
	$(TARGET_CXX) $(TARGET_CPPFLAGS) $(TARGET_CXXFLAGS) -std=c++17 -fexceptions -frtti \
		-I$(PKG_BUILD_DIR)/vendor $(PKG_BUILD_DIR)/main.cpp -o $(PKG_BUILD_DIR)/pipit-ac \
		$(TARGET_LDFLAGS) $(PIPIT_TLS_LIBS) $(PIPIT_RUNTIME_LIBS)
endef

define Package/pipit-ac/install
	$(INSTALL_DIR) $(1)/usr/share/licenses/pipit-ac
	$(INSTALL_DATA) ./licenses/*.txt $(1)/usr/share/licenses/pipit-ac/
	$(if $(filter 1,$(PIPIT_BUNDLE_RUNTIME)),$(INSTALL_DATA) ./runtime-licenses/*.txt $(1)/usr/share/licenses/pipit-ac/)
	$(INSTALL_DATA) ./src/vendor/LICENSE $(1)/usr/share/licenses/pipit-ac/JSON-LICENSE.txt
	$(INSTALL_DIR) $(1)/usr/sbin $(1)/usr/libexec/rpcd $(1)/etc/config $(1)/etc/init.d
	$(INSTALL_BIN) $(PKG_BUILD_DIR)/pipit-ac $(1)/usr/sbin/
	$(LN) pipit-ac $(1)/usr/sbin/pipit-ctl
	$(LN) ../../sbin/pipit-ac $(1)/usr/libexec/rpcd/pipit
	$(INSTALL_BIN) ./files/init $(1)/etc/init.d/pipit
	$(INSTALL_CONF) ./files/config $(1)/etc/config/pipit
	$(INSTALL_DIR) $(1)/etc/hotplug.d/iface
	$(INSTALL_DATA) ./files/iface $(1)/etc/hotplug.d/iface/90-pipit
	$(INSTALL_DIR) $(1)/lib/upgrade/keep.d
	$(INSTALL_DATA) ./files/backup $(1)/lib/upgrade/keep.d/pipit
endef

$(eval $(call BuildPackage,pipit-ac))
