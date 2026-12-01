import 'dart:async';
import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:barq_admin/models.dart';

void main() {
  test(
    'outbox keeps the same idempotency key after an interrupted request',
    () async {
      final pending = [
        {
          'idempotencyKey': 'stable-after-timeout',
          'title': 'مهمة انقطع إرسالها',
          'description': 'تبقى حتى تأكيد الخادم',
        },
      ];
      var attempts = 0;
      String? observedKey;
      final retained = await retryOutboxDrafts(pending, (item) async {
        attempts++;
        observedKey ??= item['idempotencyKey'] as String;
        expect(item['idempotencyKey'], observedKey);
        if (attempts == 1) throw TimeoutException('connection interrupted');
        return true;
      });

      expect(retained, hasLength(1));
      expect(retained.single['idempotencyKey'], 'stable-after-timeout');

      final completed = await retryOutboxDrafts(retained, (item) async {
        attempts++;
        expect(item['idempotencyKey'], observedKey);
        return true;
      });
      expect(completed, isEmpty);
      expect(attempts, 2);
    },
  );


  test('outbox sync preserves drafts added while a request is in flight', () {
    final attempted = [
      {'idempotencyKey': 'sending-1', 'title': 'قيد الإرسال'},
    ];
    final remaining = <Map<String, dynamic>>[];
    final latest = [
      {'idempotencyKey': 'sending-1', 'title': 'قيد الإرسال'},
      {'idempotencyKey': 'new-while-sending', 'title': 'أضيفت أثناء الإرسال'},
    ];

    final merged = mergeOutboxAfterSync(
      attempted: attempted,
      remaining: remaining,
      latest: latest,
    );

    expect(merged, hasLength(1));
    expect(merged.single['idempotencyKey'], 'new-while-sending');
    expect(merged.single['title'], 'أضيفت أثناء الإرسال');
  });

  test('admin task serialization preserves recovery checkpoint fields', () {
    final task = AdminTask.fromJson({
      'id': 'task-1',
      'title': 'مراجعة الاستعادة',
      'status': 'queued',
      'description': 'اختبار حفظ البيانات',
      'next_action': 'إعادة المحاولة',
      'priority': 'high',
      'checkpoint_version': 3,
    });

    final restored = AdminTask.fromJson(task.toJson());
    expect(restored.id, 'task-1');
    expect(restored.title, 'مراجعة الاستعادة');
    expect(restored.nextAction, 'إعادة المحاولة');
    expect(restored.priority, 'high');
    expect(restored.checkpointVersion, 3);
  });

  test('launch readiness status wire values survive serialization', () {
    for (final status in LaunchReadinessStatus.values) {
      final item = LaunchReadinessItem(
        id: 'gate-${status.name}',
        title: 'بوابة اختبار',
        description: 'تحقق من الحالة',
        status: status,
        evidence: 'evidence',
      );

      final restored = LaunchReadinessItem.fromJson(item.toJson());
      expect(restored.status, status);
      expect(restored.id, item.id);
      expect(restored.evidence, item.evidence);
    }
  });

  test('offline outbox normalization trims keys and titles before replay', () {
    final normalized = normalizeOutboxDrafts([
      {
        'idempotencyKey': '  stable-1  ',
        'title': '  مهمة تجريبية  ',
        'description': '  وصف  ',
      },
      {
        'idempotencyKey': 'stable-1',
        'title': 'نسخة مكررة',
      },
      {
        'idempotencyKey': '   ',
        'title': 'مفتاح فارغ',
      },
      {
        'idempotencyKey': 'stable-2',
        'title': '   ',
      },
    ]);

    expect(normalized, hasLength(1));
    expect(normalized.single['idempotencyKey'], 'stable-1');
    expect(normalized.single['title'], 'مهمة تجريبية');
    expect(normalized.single['description'], 'وصف');
    expect(normalized.single['priority'], 'normal');
  });

  test(
    'outbox merge keeps one local draft and does not duplicate synced task',
    () {
      const serverTasks = [
        AdminTask(
          id: 'local-stable-1',
          title: 'تمت مزامنتها',
          status: 'queued',
        ),
      ];
      final merged = mergeOutboxDrafts(serverTasks, [
        {
          'idempotencyKey': ' stable-1 ',
          'title': 'مهمة محلية',
        },
        {
          'idempotencyKey': 'stable-2',
          'title': 'مهمة غير متصلة',
        },
        {
          'idempotencyKey': ' stable-2 ',
          'title': 'نسخة مكررة',
        },
      ]);

      expect(merged.map((task) => task.id).toList(), [
        'local-stable-2',
        'local-stable-1',
      ]);
      expect(merged.first.title, 'مهمة غير متصلة');
      expect(merged.last.status, 'queued');
    },
  );

  test(
    'outbox normalization preserves explicit task priority and stable key',
    () {
      final normalized = normalizeOutboxDrafts([
        {
          'idempotencyKey': 'stable-priority',
          'title': 'مهمة عالية',
          'priority': 'high',
        },
      ]);

      expect(normalized.single['idempotencyKey'], 'stable-priority');
      expect(normalized.single['priority'], 'high');
    },
  );

  test(
    'restored outbox drafts remain stable and deduplicated after restart',
    () {
      final persisted = jsonEncode([
        {
          'idempotencyKey': ' restart-key ',
          'title': ' مهمة بعد إعادة التشغيل ',
          'description': ' محفوظة ',
          'priority': 'high',
        },
        {
          'idempotencyKey': 'restart-key',
          'title': 'نسخة لا يجب إعادة إرسالها',
        },
      ]);

      final restored = normalizeOutboxDrafts(
        (jsonDecode(persisted) as List)
            .whereType<Map>()
            .map((item) => Map<String, dynamic>.from(item))
            .toList(),
      );

      expect(restored, hasLength(1));
      expect(restored.single['idempotencyKey'], 'restart-key');
      expect(restored.single['title'], 'مهمة بعد إعادة التشغيل');
      expect(restored.single['priority'], 'high');
    },
  );
}
