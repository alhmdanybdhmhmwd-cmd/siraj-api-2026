import 'dart:async';
import 'dart:io';
import 'package:flutter_test/flutter_test.dart';
import 'package:barq/barq_guardian.dart';

void main() {
  test('Guardian retries one transient read failure and never loops indefinitely', () async {
    var attempts = 0;
    final result = await barqGuardianRetryRead<int>(
      action: () async => ++attempts == 1 ? 503 : 200,
      isTransientResponse: (status) => status == 502 || status == 503 || status == 504,
      isTransientError: (_) => false,
      wait: (_) async {},
    );
    expect(result, 200);
    expect(attempts, 2);

    attempts = 0;
    final permanent = await barqGuardianRetryRead<int>(
      action: () async { attempts++; return 404; },
      isTransientResponse: (status) => status >= 500,
      isTransientError: (_) => false,
      wait: (_) async {},
    );
    expect(permanent, 404);
    expect(attempts, 1);
  });

  test('Guardian does not retry non-transient read exceptions', () async {
    var attempts = 0;
    await expectLater(
      barqGuardianRetryRead<int>(
        action: () async { attempts++; throw const FormatException('bad response'); },
        isTransientResponse: (_) => false,
        isTransientError: (error) => error is TimeoutException || error is SocketException,
        wait: (_) async {},
      ),
      throwsA(isA<FormatException>()),
    );
    expect(attempts, 1);
  });

  test('Guardian maps only known BARQ feature areas', () {
    expect(barqGuardianAreaForPath('/api/messages'), 'chat');
    expect(barqGuardianAreaForPath('/api/groups/1'), 'groups');
    expect(barqGuardianAreaForPath('/api/statuses'), 'spark');
    expect(barqGuardianAreaForPath('/api/media'), 'media');
    expect(barqGuardianAreaForPath('/api/profile'), 'profile');
    expect(barqGuardianAreaForPath('/api/profile/photo'), 'media');
  });

  test('Guardian error type contains only a bounded type name', () {
    expect(barqGuardianSafeErrorType(TimeoutException('private text')), 'TimeoutException');
    expect(barqGuardianSafeErrorType(StateError('phone number 12345')), 'StateError');
    expect(barqGuardianSafeErrorType(null), 'UnknownError');
    expect(barqGuardianSafeErrorType(const FormatException('secret')), 'FormatException');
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

  test('Guardian retries one transient exception once, then surfaces the second failure', () async {
    var attempts = 0;
    await expectLater(
      barqGuardianRetryRead<int>(
        action: () async {
          attempts++;
          throw TimeoutException('temporary network timeout');
        },
        isTransientResponse: (_) => false,
        isTransientError: (error) => error is TimeoutException,
        wait: (_) async {},
      ),
      throwsA(isA<TimeoutException>()),
    );
    expect(attempts, 2);
  });

  test('Guardian retries a transient response only once even if the retry is transient', () async {
    var attempts = 0;
    final result = await barqGuardianRetryRead<int>(
      action: () async => ++attempts == 1 ? 503 : 504,
      isTransientResponse: (status) => status >= 500,
      isTransientError: (_) => false,
      wait: (_) async {},
    );
    expect(result, 504);
    expect(attempts, 2);
  });

}
