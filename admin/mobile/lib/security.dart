
/// Preserve both the historical Admin URL (which may already end in /admin)
/// and a bare service origin. The UI value is never rewritten or replaced.
String adminApiBaseWithNamespace(String value) {
  final base = value.trim().replaceFirst(RegExp(r'/+
  final uri = Uri.tryParse(value.trim());
  return uri != null &&
      uri.scheme == 'https' &&
      uri.host.isNotEmpty &&
      uri.userInfo.isEmpty &&
      !uri.hasQuery &&
      !uri.hasFragment;
}

bool isValidMasterOwnerCode(String value) {
  final code = value.trim();
  return code.length >= 16 &&
      code.length <= 128 &&
      RegExp(r'^[A-Za-z0-9_-]+$').hasMatch(code);
}
), '');
  if (base.isEmpty) return base;
  return base.endsWith('/admin') ? base : '$base/admin';
}

bool isValidAdminApiBase(String value) {
  final uri = Uri.tryParse(value.trim());
  return uri != null &&
      uri.scheme == 'https' &&
      uri.host.isNotEmpty &&
      uri.userInfo.isEmpty &&
      !uri.hasQuery &&
      !uri.hasFragment;
}

bool isValidMasterOwnerCode(String value) {
  final code = value.trim();
  return code.length >= 16 &&
      code.length <= 128 &&
      RegExp(r'^[A-Za-z0-9_-]+$').hasMatch(code);
}
