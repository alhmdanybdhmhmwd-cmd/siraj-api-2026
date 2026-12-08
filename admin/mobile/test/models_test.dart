import 'package:flutter_test/flutter_test.dart';
import 'package:barq_admin/models.dart';

void main() {
  test('AdminTask reads API snake_case and camelCase fields', () {
    final task = AdminTask.fromJson({
      'id': 'task-1',
      'title': 'Prepare BARQ launch',
      'status': 'running',
      'checkpoint_version': 4,
      'next_action': 'Review draft',
      'project_key': 'BARQ',
      'project_phase': 'phase-9',
    });
    expect(task.checkpointVersion, 4);
    expect(task.nextAction, 'Review draft');
    expect(task.projectKey, 'BARQ');
    expect(task.projectPhase, 'phase-9');
    expect(task.toJson()['status'], 'running');
  });

  test('AdminApproval safely parses preview', () {
    final approval = AdminApproval.fromJson({
      'id': 'approval-1',
      'action_type': 'public_publish',
      'status': 'pending',
      'projectKey': 'BARQ_ADMIN',
      'preview': {'summary': 'Review post', 'environment': 'external'},
    });
    expect(approval.preview['summary'], 'Review post');
    expect(approval.status, 'pending');
    expect(approval.projectKey, 'BARQ_ADMIN');
  });

  test(
    'offline outbox drafts restore beside cached tasks and deduplicate',
    () {
      const cached = [
        AdminTask(id: 'server-1', title: 'Server task', status: 'queued'),
      ];
      final pending = [
        {
          'idempotencyKey': 'offline-1',
          'title': '  Draft task  ',
          'projectKey': 'BARQ',
          'projectPhase': 'phase-9',
        },
        {'idempotencyKey': 'offline-1', 'title': 'Duplicate draft'},
        {'idempotencyKey': '', 'title': 'Invalid draft'},
        {'idempotencyKey': 'offline-2', 'title': '   '},
        {'idempotencyKey': 'offline-3', 'title': 'Legacy draft'},
      ];
      final merged = mergeOutboxDrafts(cached, pending);
      expect(
        merged.map((task) => task.id).toList(),
        ['local-offline-1', 'local-offline-3', 'server-1'],
      );
      expect(merged.first.title, 'Draft task');
      expect(merged.first.status, 'draft_offline');
      expect(merged.first.projectKey, 'BARQ');
      expect(merged.first.projectPhase, 'phase-9');
      expect(merged[1].projectKey, 'UNASSIGNED');
      expect(merged.first.nextAction, 'سيتم الإرسال عند عودة الاتصال');
    },
  );

  test(
    'workspace phase value is safe to persist when the API omits a phase',
    () {
      expect(workspacePhaseValue({'current_phase': 'Stage 12'}), 'Stage 12');
      expect(workspacePhaseValue({}), 'غير محددة');
    },
  );

  test(
    'workspace project and phase accept API snake_case and camelCase fields',
    () {
      expect(
        workspaceProjectKey({'current_project': 'BARQ_ADMIN'}),
        'BARQ_ADMIN',
      );
      expect(
        workspaceProjectKey({'currentProject': 'BARQ Admin'}),
        'BARQ_ADMIN',
      );
      expect(workspaceProjectKey({'current_project': 'BARQ'}), 'BARQ');
      expect(workspaceProjectKey({'current_project': 'unknown'}), '');
      expect(workspacePhaseLabel({'current_phase': 'Phase 9'}), 'Phase 9');
      expect(workspacePhaseLabel({'currentPhase': 'Stage 12'}), 'Stage 12');
      expect(workspacePhaseLabel({}), 'لم تُحدد المرحلة');
    },
  );
}
