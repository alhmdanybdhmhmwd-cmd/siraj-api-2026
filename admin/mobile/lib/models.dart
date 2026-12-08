String workspaceProjectKey(Map<String, dynamic> workspace) {
  final raw =
      (workspace['current_project'] ?? workspace['currentProject'] ?? '')
          .toString()
          .trim()
          .toUpperCase()
          .replaceAll(RegExp(r'[\s-]+'), '_');
  if (raw == 'BARQADMIN' || raw == 'BARQ_ADMIN' || raw == 'BARQ ADMIN') {
    return 'BARQ_ADMIN';
  }
  if (raw == 'BARQ') return 'BARQ';
  return '';
}

String workspacePhaseLabel(Map<String, dynamic> workspace) {
  final value = (workspace['current_phase'] ?? workspace['currentPhase'] ?? '')
      .toString()
      .trim();
  return value.isEmpty ? 'لم تُحدد المرحلة' : value;
}

String workspacePhaseValue(Map<String, dynamic> workspace) {
  final value = (workspace['current_phase'] ?? workspace['currentPhase'] ?? '')
      .toString()
      .trim();
  return value.isEmpty ? 'غير محددة' : value;
}

class AdminTask {
  const AdminTask({
    required this.id,
    required this.title,
    required this.status,
    this.description = '',
    this.nextAction = '',
    this.priority = 'normal',
    this.projectKey = 'UNASSIGNED',
    this.projectPhase = 'not set',
    this.checkpointVersion = 0,
  });

  final String id;
  final String title;
  final String status;
  final String description;
  final String nextAction;
  final String priority;
  final String projectKey;
  final String projectPhase;
  final int checkpointVersion;

  factory AdminTask.fromJson(Map<String, dynamic> json) => AdminTask(
        id: (json['id'] ?? '').toString(),
        title: (json['title'] ?? '').toString(),
        status: (json['status'] ?? 'queued').toString(),
        description: (json['description'] ?? '').toString(),
        nextAction:
            (json['next_action'] ?? json['nextAction'] ?? '').toString(),
        priority: (json['priority'] ?? 'normal').toString(),
        projectKey: (json['projectKey'] ?? json['project_key'] ?? 'UNASSIGNED')
            .toString(),
        projectPhase:
            (json['projectPhase'] ?? json['project_phase'] ?? 'not set')
                .toString(),
        checkpointVersion: (json['checkpoint_version'] ??
            json['checkpointVersion'] ??
            0) as int,
      );

  Map<String, dynamic> toJson() => {
        'id': id,
        'title': title,
        'status': status,
        'description': description,
        'next_action': nextAction,
        'priority': priority,
        'projectKey': projectKey,
        'projectPhase': projectPhase,
        'checkpoint_version': checkpointVersion,
      };
}

class AdminApproval {
  const AdminApproval({
    required this.id,
    required this.actionType,
    required this.status,
    required this.preview,
    this.projectKey = 'UNASSIGNED',
  });

  final String id;
  final String actionType;
  final String status;
  final Map<String, dynamic> preview;
  final String projectKey;

  factory AdminApproval.fromJson(Map<String, dynamic> json) => AdminApproval(
        id: (json['id'] ?? '').toString(),
        actionType:
            (json['action_type'] ?? json['actionType'] ?? '').toString(),
        status: (json['status'] ?? 'pending').toString(),
        projectKey: (json['projectKey'] ?? json['project_key'] ?? 'UNASSIGNED')
            .toString(),
        preview: Map<String, dynamic>.from(
          json['preview'] is Map ? json['preview'] as Map : const {},
        ),
      );
}

List<Map<String, dynamic>> normalizeOutboxDrafts(
  List<Map<String, dynamic>> pending,
) {
  final seenKeys = <String>{};
  final normalized = <Map<String, dynamic>>[];
  for (final source in pending) {
    final key = (source['idempotencyKey'] ?? '').toString().trim();
    final title = (source['title'] ?? '').toString().trim();
    if (key.isEmpty || title.isEmpty || !seenKeys.add(key)) continue;
    normalized.add({
      ...source,
      'idempotencyKey': key,
      'title': title,
      'description': (source['description'] ?? '').toString().trim(),
      'priority': (source['priority'] ?? 'normal').toString(),
    });
  }
  return normalized;
}

Future<List<Map<String, dynamic>>> retryOutboxDrafts(
  List<Map<String, dynamic>> pending,
  Future<bool> Function(Map<String, dynamic> item) send,
) async {
  final remaining = <Map<String, dynamic>>[];
  for (final item in normalizeOutboxDrafts(pending)) {
    try {
      if (!await send(Map<String, dynamic>.from(item))) remaining.add(item);
    } catch (_) {
      // An interrupted request may have reached the server; keep its stable key.
      remaining.add(item);
    }
  }
  return remaining;
}

List<Map<String, dynamic>> mergeOutboxAfterSync({
  required List<Map<String, dynamic>> attempted,
  required List<Map<String, dynamic>> remaining,
  required List<Map<String, dynamic>> latest,
}) {
  final attemptedKeys = normalizeOutboxDrafts(attempted)
      .map((item) => item['idempotencyKey']! as String)
      .toSet();
  final additions = normalizeOutboxDrafts(latest)
      .where((item) => !attemptedKeys.contains(item['idempotencyKey']));
  return normalizeOutboxDrafts([...remaining, ...additions]);
}

List<AdminTask> mergeOutboxDrafts(
  List<AdminTask> serverTasks,
  List<Map<String, dynamic>> pending,
) {
  final existingIds = serverTasks.map((task) => task.id).toSet();
  final drafts = <AdminTask>[];
  for (final item in normalizeOutboxDrafts(pending)) {
    final key = item['idempotencyKey']! as String;
    final title = item['title']! as String;
    final id = 'local-' + key;
    if (!existingIds.add(id)) continue;
    drafts.add(
      AdminTask(
        id: id,
        title: title,
        description: (item['description'] ?? '').toString(),
        priority: (item['priority'] ?? 'normal').toString(),
        projectKey: (item['projectKey'] ?? 'UNASSIGNED').toString(),
        projectPhase: (item['projectPhase'] ?? 'not set').toString(),
        status: 'draft_offline',
        nextAction: 'سيتم الإرسال عند عودة الاتصال',
      ),
    );
  }
  return [...drafts, ...serverTasks];
}

enum LaunchReadinessStatus {
  notStarted,
  inProgress,
  blocked,
  verified,
  ownerApprovalRequired,
}

extension LaunchReadinessStatusLabel on LaunchReadinessStatus {
  String get label {
    switch (this) {
      case LaunchReadinessStatus.notStarted:
        return 'لم يبدأ';
      case LaunchReadinessStatus.inProgress:
        return 'قيد التنفيذ';
      case LaunchReadinessStatus.blocked:
        return 'متوقف بعائق';
      case LaunchReadinessStatus.verified:
        return 'تم التحقق';
      case LaunchReadinessStatus.ownerApprovalRequired:
        return 'يتطلب موافقة المالك';
    }
  }

  String get wireValue => name.replaceAllMapped(
        RegExp(r'[A-Z]'),
        (match) => '_' + match.group(0)!.toLowerCase(),
      );
}

class LaunchReadinessItem {
  const LaunchReadinessItem({
    required this.id,
    required this.title,
    required this.description,
    required this.status,
    this.evidence = '',
  });

  final String id;
  final String title;
  final String description;
  final LaunchReadinessStatus status;
  final String evidence;

  factory LaunchReadinessItem.fromJson(Map<String, dynamic> json) {
    final rawStatus = (json['status'] ?? '').toString();
    final status = LaunchReadinessStatus.values.firstWhere(
      (value) => value.wireValue == rawStatus,
      orElse: () => LaunchReadinessStatus.notStarted,
    );
    return LaunchReadinessItem(
      id: (json['id'] ?? '').toString(),
      title: (json['title'] ?? '').toString(),
      description: (json['description'] ?? '').toString(),
      status: status,
      evidence: (json['evidence'] ?? '').toString(),
    );
  }

  Map<String, dynamic> toJson() => {
        'id': id,
        'title': title,
        'description': description,
        'status': status.wireValue,
        'evidence': evidence,
      };
}

List<LaunchReadinessItem> defaultLaunchReadinessItems() => const [
      LaunchReadinessItem(
        id: 'source_ci',
        title: 'اكتمال الكود واختبارات CI',
        description: 'تحقق من نجاح الاختبارات على آخر commit بالضبط.',
        status: LaunchReadinessStatus.inProgress,
        evidence: 'نجاح الاختبارات السابقة لا يثبت نجاح التعديلات الجديدة.',
      ),
      LaunchReadinessItem(
        id: 'preview',
        title: 'اختبار Preview المعزول',
        description: 'تحقق من فصل Worker وقاعدة البيانات والصفوف عن الإنتاج.',
        status: LaunchReadinessStatus.blocked,
        evidence: 'بانتظار صلاحيات Cloudflare وموارد Preview المنفصلة.',
      ),
      LaunchReadinessItem(
        id: 'device',
        title: 'اختبار الهاتف الحقيقي',
        description:
            'تحقق من الدخول والتنقل والاستعادة والأداء على الجهاز المستهدف.',
        status: LaunchReadinessStatus.blocked,
        evidence: 'يتطلب موافقة المالك على نسخة اختبار محددة.',
      ),
      LaunchReadinessItem(
        id: 'security_privacy',
        title: 'مراجعة الأمان والخصوصية',
        description: 'راجع الصلاحيات والبيانات وسجل التدقيق وعزل مساحات العمل.',
        status: LaunchReadinessStatus.inProgress,
      ),
      LaunchReadinessItem(
        id: 'recovery',
        title: 'خطة الاستعادة والتراجع',
        description:
            'وثّق طريقة إيقاف التغيير واستعادة الخدمة دون فقد السجلات.',
        status: LaunchReadinessStatus.notStarted,
      ),
      LaunchReadinessItem(
        id: 'release_approval',
        title: 'اعتماد الإصدار النهائي',
        description:
            'لا نشر ولا توزيع قبل مراجعة تفاصيل الإصدار والموافقة عليه.',
        status: LaunchReadinessStatus.ownerApprovalRequired,
      ),
    ];

class GrowthMetric {
  const GrowthMetric({
    required this.key,
    required this.label,
    required this.value,
    required this.unit,
    required this.status,
    required this.sourceId,
    required this.sourceStatus,
    required this.periodKey,
    required this.scope,
    required this.confidence,
    required this.reason,
    this.observedAt,
  });

  final String key;
  final String label;
  final num? value;
  final String unit;
  final String status;
  final String sourceId;
  final String sourceStatus;
  final String periodKey;
  final String scope;
  final String confidence;
  final String reason;
  final String? observedAt;

  factory GrowthMetric.fromJson(Map<String, dynamic> json) {
    final source = json['source'] is Map
        ? Map<String, dynamic>.from(json['source'] as Map)
        : <String, dynamic>{};
    final period = json['period'] is Map
        ? Map<String, dynamic>.from(json['period'] as Map)
        : <String, dynamic>{};
    final freshness = json['freshness'] is Map
        ? Map<String, dynamic>.from(json['freshness'] as Map)
        : <String, dynamic>{};
    return GrowthMetric(
      key: (json['key'] ?? '').toString(),
      label: (json['label'] ?? '').toString(),
      value: json['value'] is num ? json['value'] as num : null,
      unit: (json['unit'] ?? '').toString(),
      status: (json['status'] ?? 'unavailable').toString(),
      sourceId: (source['id'] ?? 'unknown').toString(),
      sourceStatus: (source['status'] ?? 'unknown').toString(),
      periodKey: (period['key'] ?? 'unknown').toString(),
      scope: (json['scope'] ?? 'unknown').toString(),
      confidence: (json['confidence'] ?? 'none').toString(),
      reason: (json['reason'] ?? 'unknown').toString(),
      observedAt: freshness['observedAt']?.toString(),
    );
  }
}

class CampaignDraft {
  const CampaignDraft({
    required this.id,
    required this.title,
    required this.language,
    required this.channel,
    required this.content,
    this.status = 'draft',
  });

  final String id;
  final String title;
  final String language;
  final String channel;
  final String content;
  final String status;

  factory CampaignDraft.fromJson(Map<String, dynamic> json) => CampaignDraft(
        id: (json['id'] ?? '').toString(),
        title: (json['title'] ?? '').toString(),
        language: (json['language'] ?? 'ar').toString(),
        channel: (json['channel'] ?? 'other').toString(),
        content: (json['content'] ?? '').toString(),
        status: (json['status'] ?? 'draft').toString(),
      );
}
