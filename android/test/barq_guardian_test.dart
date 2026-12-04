import 'dart:async';
import 'package:flutter_test/flutter_test.dart';
import 'package:barq/barq_guardian.dart';

void main() {
  test('Guardian maps only known BARQ feature areas', () {
    expect(barqGuardianAreaForPath('/api/messages'), 'chat');
    expect(barqGuardianAreaForPath('/api/groups/1'), 'groups');
    expect(barqGuardianAreaForPath('/api/statuses'), 'spark');
    expect(barqGuardianAreaForPath('/api/media'), 'media');
    expect(barqGuardianAreaForPath('/api/profile'), 'unknown');
  });

  test('Guardian error type contains only a bounded type name', () {
    expect(barqGuardianSafeErrorType(const TimeoutException('private text')), 'TimeoutException');
    expect(barqGuardianSafeErrorType(StateError('phone number 12345')), 'StateError');
    expect(barqGuardianSafeErrorType(null), 'UnknownError');
    expect(barqGuardianSafeErrorType(FormatException('secret')), 'FormatException');
  });

  test('Guardian queue is bounded and preserves newest reports', () {
    final events = List.generate(25, (index) => {'eventId': '$index'});
    final bounded = barqGuardianBoundedQueue(events);
    expect(bounded, hasLength(20));
    expect(bounded.first['eventId'], '5');
    expect(bounded.last['eventId'], '24');
    expect(barqGuardianBoundedQueue(events, limit: 3), [
      {'eventId': '22'}, {'eventId': '23'}, {'eventId': '24'}
    ]);
  });
}
