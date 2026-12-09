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


bool isAdminCacheFresh(
  DateTime? fetchedAt,
  DateTime now, {
  Duration maxAge = const Duration(seconds: 60),
}) {
  if (fetchedAt == null) return false;
  final age = now.difference(fetchedAt);
  return !age.isNegative && age <= maxAge;
}
