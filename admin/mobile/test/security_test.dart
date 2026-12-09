import 'package:flutter_test/flutter_test.dart';
import 'package:barq_admin/security.dart'
    show isAdminCacheFresh, isValidAdminApiBase, isValidMasterOwnerCode;

void main() {
  test('accepts HTTPS Admin API URLs with an optional path', () {
    expect(isValidAdminApiBase('https://admin.example.com'), isTrue);
    expect(isValidAdminApiBase('https://admin.example.com/api/v1'), isTrue);
  });

  test('rejects insecure or ambiguous Admin API URLs', () {
    expect(isValidAdminApiBase('http://admin.example.com'), isFalse);
    expect(isValidAdminApiBase('admin.example.com'), isFalse);
    expect(isValidAdminApiBase('https:///missing-host'), isFalse);
    expect(
      isValidAdminApiBase('https://user:pass@admin.example.com'),
      isFalse,
    );
    expect(
      isValidAdminApiBase('https://admin.example.com?token=secret'),
      isFalse,
    );
    expect(
      isValidAdminApiBase('https://admin.example.com#fragment'),
      isFalse,
    );
    expect(isValidAdminApiBase(''), isFalse);
  });

  test('accepts a bounded strong master owner code format', () {
    expect(isValidMasterOwnerCode('A1b2C3d4E5f6G7h8'), isTrue);
    expect(isValidMasterOwnerCode('owner-code_123456'), isTrue);
  });

  test('rejects short, long, empty, or unsafe master owner codes', () {
    expect(isValidMasterOwnerCode('short'), isFalse);
    expect(isValidMasterOwnerCode(''), isFalse);
    expect(isValidMasterOwnerCode(List.filled(129, 'A').join()), isFalse);
    expect(isValidMasterOwnerCode('owner code with spaces'), isFalse);
    expect(isValidMasterOwnerCode('owner/code?token=x'), isFalse);
  });
  test(
      'page cache is reused only while its 15-second freshness window is valid',
      () {
    final now = DateTime.utc(2026, 12, 10, 12);
    expect(isAdminCacheFresh(null, now), isFalse);
    expect(
      isAdminCacheFresh(now.subtract(const Duration(seconds: 5)), now),
      isTrue,
    );
    expect(
      isAdminCacheFresh(now.subtract(const Duration(seconds: 15)), now),
      isTrue,
    );
    expect(
      isAdminCacheFresh(now.subtract(const Duration(seconds: 16)), now),
      isFalse,
    );
    expect(
      isAdminCacheFresh(now.add(const Duration(seconds: 1)), now),
      isFalse,
    );
  });
}
