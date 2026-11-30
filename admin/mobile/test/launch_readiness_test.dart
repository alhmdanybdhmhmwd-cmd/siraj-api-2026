import 'package:flutter_test/flutter_test.dart';
import 'package:barq_admin/models.dart';

void main() {
  test('launch readiness status round-trips using stable wire values', () {
    for (final status in LaunchReadinessStatus.values) {
      final item = LaunchReadinessItem(
        id: 'test',
        title: 'Test item',
        description: 'Description',
        status: status,
        evidence: 'Evidence',
      );

      final restored = LaunchReadinessItem.fromJson(item.toJson());

      expect(restored.status, status);
      expect(restored.id, item.id);
      expect(restored.evidence, item.evidence);
    }
  });

  test('unknown launch readiness status safely defaults to not started', () {
    final item = LaunchReadinessItem.fromJson({
      'id': 'future',
      'title': 'Future status',
      'description': 'Unknown values must not be treated as verified',
      'status': 'unrecognized_state',
    });

    expect(item.status, LaunchReadinessStatus.notStarted);
  });

  test('offline outbox drafts remain stable and deduplicate by idempotency key',
      () {
    final server = [
      const AdminTask(
          id: 'server-1', title: 'Already synced', status: 'queued'),
    ];
    final pending = [
      {
        'idempotencyKey': 'stable-1',
        'title': 'Offline task',
        'description': 'Saved locally'
      },
      {'idempotencyKey': 'stable-1', 'title': 'Duplicate local copy'},
      {'idempotencyKey': '', 'title': 'Invalid without key'},
      {'idempotencyKey': 'stable-2', 'title': '   '},
    ];

    final merged = mergeOutboxDrafts(server, pending);

    expect(merged.map((task) => task.id).toList(), [
      'local-stable-1',
      'server-1',
    ]);
    expect(merged.first.status, 'draft_offline');
    expect(merged.first.nextAction, 'سيتم الإرسال عند عودة الاتصال');
    expect(merged.first.description, 'Saved locally');
  });

  test('synced server task list is not duplicated by pending outbox replay',
      () {
    const server = [
      AdminTask(
          id: 'local-stable-1', title: 'Synced task', status: 'queued'),
    ];
    final merged = mergeOutboxDrafts(server, [
      {'idempotencyKey': 'stable-1', 'title': 'Synced task'},
    ]);

    expect(merged, hasLength(1));
    expect(merged.single.status, 'queued');
  });

  test('campaign draft model preserves content and always defaults to draft',
      () {
    final draft = CampaignDraft.fromJson({
      'id': 'draft-1',
      'title': 'BARQ launch',
      'language': 'ar',
      'channel': 'social',
      'content': 'مسودة للمراجعة فقط',
    });

    expect(draft.id, 'draft-1');
    expect(draft.content, 'مسودة للمراجعة فقط');
    expect(draft.status, 'draft');
  });

  test(
      'growth metric parser preserves unavailable and source freshness metadata',
      () {
    final metric = GrowthMetric.fromJson({
      'key': 'retention_7d',
      'label': 'الاحتفاظ خلال 7 أيام',
      'value': null,
      'unit': 'percent',
      'status': 'unavailable',
      'source': {'id': 'retention', 'status': 'not_configured'},
      'period': {'key': 'last_30_days'},
      'scope': 'workspace',
      'freshness': {'observedAt': null},
      'confidence': 'none',
      'reason': 'trusted_analytics_source_not_connected',
    });

    expect(metric.value, isNull);
    expect(metric.status, 'unavailable');
    expect(metric.sourceId, 'retention');
    expect(metric.sourceStatus, 'not_configured');
    expect(metric.scope, 'workspace');
    expect(metric.confidence, 'none');
  });

  test('default launch checklist keeps external and approval gates explicit',
      () {
    final items = defaultLaunchReadinessItems();
    final byId = {for (final item in items) item.id: item};

    expect(
        byId.keys,
        containsAll([
          'source_ci',
          'preview',
          'device',
          'security_privacy',
          'recovery',
          'release_approval',
        ]));
    expect(byId['preview']!.status, LaunchReadinessStatus.blocked);
    expect(byId['device']!.status, LaunchReadinessStatus.blocked);
    expect(
      byId['release_approval']!.status,
      LaunchReadinessStatus.ownerApprovalRequired,
    );
    expect(
      byId['source_ci']!.status,
      isNot(LaunchReadinessStatus.verified),
    );
  });
}
