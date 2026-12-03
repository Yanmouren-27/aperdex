cask "aperdex" do
  version "1.5.0"
  sha256 "REPLACE_WITH_GENERATE_PACKAGE_MANIFESTS_SCRIPT_DMG_SHA256"

  url "https://github.com/Yanmouren-27/aperdex/releases/download/v#{version}/Aperdex-#{version}-arm64.dmg"
  name "Aperdex"
  desc "Offline local AI search for photos, screenshot OCR, faces, RAWs, and video timestamps"
  homepage "https://aperdex.yanmouren.cc/"

  depends_on macos: ">= :ventura"
  depends_on arch: :arm64

  app "Aperdex.app"

  postflight do
    system_command "/usr/bin/xattr",
                   args: ["-dr", "com.apple.quarantine", "#{appdir}/Aperdex.app"],
                   sudo: false
  end

  zap trash: [
    "~/Library/Application Support/Aperdex",
    "~/Library/Preferences/io.yanmouren.aperdex.plist",
  ]
end
