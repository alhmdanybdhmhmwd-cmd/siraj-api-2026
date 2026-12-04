import 'dart:async';
import 'dart:convert';
import 'dart:math' as math;
import 'dart:ui' as ui;
import 'package:material_ui/material_ui.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:http/http.dart' as http;

const int barqGuardianQueueLimit = 20;
const String barqGuardianAppVersion = '1.3.7+22';

Future<T> barqGuardianRetryRead<T>({
  required Future<T> Function() action,
  required bool Function(T response) isTransientResponse,
  required bool Function(Object error) isTransientError,
  Future<void> Function(Duration duration)? wait,
  Duration backoff = const Duration(milliseconds: 300),
}) async {
  try {
    final first = await action();
    if (!isTransientResponse(first)) return first;
  } catch (error) {
    if (!isTransientError(error)) rethrow;
  }
  await (wait ?? (duration) => Future<void>.delayed(duration))(backoff);
  return action();
}

String barqGuardianAreaForPath(String path) {
  if (path.startsWith('/api/login') || path.startsWith('/api/register') ||
      path.startsWith('/api/password') || path.startsWith('/api/recovery')) {
    return 'auth';
  }
  if (path.startsWith('/api/groups')) return 'groups';
  if (path.startsWith('/api/statuses')) return 'spark';
  if (path.startsWith('/api/media') || path.startsWith('/api/profile/photo')) return 'media';
  if (path.startsWith('/api/profile')) return 'profile';
  if (path.startsWith('/api/contacts') || path.startsWith('/api/friends')) return 'contacts';
  if (path.startsWith('/api/messages') || path.startsWith('/api/conversations')) return 'chat';
  if (path.startsWith('/api/sync')) return 'sync';
  if (path.startsWith('/api/notifications')) return 'notifications';
  return 'unknown';
}

String barqGuardianSafeErrorType(Object? error) {
  final raw = error?.runtimeType.toString() ?? 'UnknownError';
  final safe = raw.replaceAll(RegExp(r'[^A-Za-z0-9_.<>-]'), '');
  return safe.isEmpty ? 'UnknownError' : safe.substring(0, math.min(64, safe.length));
}

List<Map<String, dynamic>> barqGuardianBoundedQueue(
  List<Map<String, dynamic>> events, {
  int limit = barqGuardianQueueLimit,
}) {
  final safeLimit = limit.clamp(1, barqGuardianQueueLimit).toInt();
  if (events.length <= safeLimit) return List<Map<String, dynamic>>.from(events);
  return events.sublist(events.length - safeLimit);
}

/// Privacy-minimal local error queue. No message text, phone numbers, usernames,
/// request URLs, stack traces or exception text are stored or uploaded.
class BarqGuardian with WidgetsBindingObserver {
  BarqGuardian._();
  static final BarqGuardian instance = BarqGuardian._();
  static const FlutterSecureStorage _storage = FlutterSecureStorage();
  static const String _queueKey = 'barq_guardian_diagnostics_v1';
  static final http.Client _client = http.Client();
  static Future<void> _writeTail = Future<void>.value();
  static bool _initialized = false;
  static bool _flushing = false;
  static String Function()? _apiBaseProvider;
  static String? Function()? _tokenProvider;

  static void initialize({
    required String Function() apiBaseProvider,
    required String? Function() tokenProvider,
  }) {
    if (_initialized) return;
    _initialized = true;
    _apiBaseProvider = apiBaseProvider;
    _tokenProvider = tokenProvider;
    WidgetsBinding.instance.addObserver(instance);
    final previousFlutterHandler = FlutterError.onError;
    FlutterError.onError = (details) {
      if (previousFlutterHandler != null) {
        previousFlutterHandler(details);
      } else {
        FlutterError.presentError(details);
      }
      unawaited(record(category: 'flutter_error', area: 'ui', error: details.exception));
    };
    final previousPlatformHandler = ui.PlatformDispatcher.instance.onError;
    ui.PlatformDispatcher.instance.onError = (error, stack) {
      unawaited(record(category: 'platform_error', area: 'runtime', error: error));
      return previousPlatformHandler?.call(error, stack) ?? false;
    };
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed) unawaited(flush());
  }

  static Future<void> record({
    required String category,
    required String area,
    Object? error,
  }) async {
    const categories = {'flutter_error', 'platform_error', 'network_error', 'startup_error', 'ui_error', 'background_sync_error'};
    const areas = {'startup', 'runtime', 'auth', 'chat', 'groups', 'media', 'contacts', 'spark', 'sync', 'notifications', 'profile', 'ui', 'unknown'};
    if (!categories.contains(category)) return;
    final safeArea = areas.contains(area) ? area : 'unknown';
    final now = DateTime.now();
    final random = math.Random.secure().nextInt(0x7fffffff).toRadixString(16);
    final event = <String, dynamic>{
      'eventId': '${now.microsecondsSinceEpoch}_$random',
      'category': category,
      'area': safeArea,
      'errorType': barqGuardianSafeErrorType(error),
      'appVersion': barqGuardianAppVersion,
      'occurredAt': now.toUtc().toIso8601String(),
    };
    final next = _writeTail.then((_) async {
      try {
        final queue = await _readQueue();
        queue.add(event);
        await _storage.write(key: _queueKey, value: jsonEncode(barqGuardianBoundedQueue(queue)));
      } catch (_) {
        // Diagnostics must never interrupt messaging or startup.
      }
    });
    _writeTail = next.catchError((_) {});
    await _writeTail;
  }

  static Future<List<Map<String, dynamic>>> _readQueue() async {
    try {
      final raw = await _storage.read(key: _queueKey);
      if (raw == null || raw.isEmpty) return [];
      final decoded = jsonDecode(raw);
      if (decoded is! List) return [];
      return decoded.whereType<Map>().map((item) => Map<String, dynamic>.from(item)).toList();
    } catch (_) {
      return [];
    }
  }

  static Future<void> flush({String? apiBase, String? token}) async {
    if (_flushing) return;
    final base = (apiBase ?? _apiBaseProvider?.call() ?? '').trim();
    final authToken = token ?? _tokenProvider?.call();
    if (base.isEmpty || authToken == null || authToken.isEmpty) return;
    _flushing = true;
    try {
      await _writeTail;
      final pending = await _readQueue();
      if (pending.isEmpty) return;
      final batch = pending.take(barqGuardianQueueLimit).toList();
      final response = await _client.post(
        Uri.parse('$base/api/diagnostics/mobile'),
        headers: {'Authorization': 'Bearer $authToken', 'Content-Type': 'application/json', 'Accept': 'application/json'},
        body: jsonEncode({'events': batch}),
      ).timeout(const Duration(seconds: 8));
      if (response.statusCode < 200 || response.statusCode >= 300) return;
      final sentIds = batch.map((event) => event['eventId']?.toString()).toSet();
      final next = _writeTail.then((_) async {
        final current = await _readQueue();
        final remaining = current.where((event) => !sentIds.contains(event['eventId']?.toString())).toList();
        if (remaining.isEmpty) {
          await _storage.delete(key: _queueKey);
        } else {
          await _storage.write(key: _queueKey, value: jsonEncode(remaining));
        }
      });
      _writeTail = next.catchError((_) {});
      await _writeTail;
    } catch (_) {
      // Preserve queued reports for the next resume or authenticated session.
    } finally {
      _flushing = false;
    }
  }
}
