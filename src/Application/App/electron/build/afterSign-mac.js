// Ad-hoc sign the macOS app when electron-builder did not sign it with a
// Developer ID (no certificate available). Apple Silicon refuses to launch
// arm64 code without at least an ad-hoc signature, and the bundled Python
// binaries and wheels (.so files) must be covered by the app's signature.
const { execFileSync } = require('child_process');
const path = require('path');

exports.default = async function (context) {
  if (context.electronPlatformName !== 'darwin') return;

  const appPath = path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`);

  try {
    execFileSync('codesign', ['--verify', '--deep', '--strict', appPath], { stdio: 'ignore' });
    return; // Already validly signed (e.g. with a Developer ID certificate)
  } catch {
    // Not signed, or signature invalid - fall through to ad-hoc signing
  }

  console.log(`  • ad-hoc signing ${appPath}`);
  execFileSync('codesign', ['--force', '--deep', '--sign', '-', appPath], { stdio: 'inherit' });
};
