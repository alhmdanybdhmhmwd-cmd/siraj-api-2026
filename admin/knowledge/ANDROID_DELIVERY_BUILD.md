# BARQ Admin Android delivery build

This branch exists only to execute the approved, build-only Android delivery workflow.

- App source: `barq-admin-phase12-release-readiness-2026-12-01`
- Target: ARM64 debug APK for Android devices
- Checks: Flutter dependency resolution, analyze, and unit/widget tests
- Output: temporary GitHub Actions artifact with APK and SHA-256 checksum
- No production deployment, store publishing, live migration, or production signing

The owner explicitly approved creation of this installable debug candidate on 2026-12-01. A successful cloud build does not replace installation and runtime verification on the owner's Galaxy S7 / Android 8 device.
