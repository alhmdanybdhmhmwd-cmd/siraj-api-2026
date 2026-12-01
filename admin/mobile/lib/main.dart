import 'dart:async';
import 'dart:convert';
import 'dart:math';
import 'dart:io' show Platform;

import 'package:material_ui/material_ui.dart';
import 'package:flutter/services.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_appauth/flutter_appauth.dart';
import 'package:http/http.dart' as http;
import 'package:image_picker/image_picker.dart';
import 'package:share_plus/share_plus.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'models.dart';
import 'security.dart';

const _blue = Color(0xFF2785FF);
const _gold = Color(0xFFE8B95B);
const _surface = Color(0xFF151E31);
const _background = Color(0xFF0A1020);
const _googleOidcClientId = String.fromEnvironment(
  'BARQ_GOOGLE_OIDC_CLIENT_ID',
);

void main() => runApp(const BarqAdminApp());

class BarqAdminApp extends StatelessWidget {
  const BarqAdminApp({super.key});

  @override
  Widget build(BuildContext context) => MaterialApp(
        debugShowCheckedModeBanner: false,
        title: 'BARQ Admin',
        theme: ThemeData(
          useMaterial3: true,
          brightness: Brightness.dark,
          scaffoldBackgroundColor: _background,
          colorScheme: ColorScheme.fromSeed(
            seedColor: _blue,
            brightness: Brightness.dark,
            surface: _surface,
          ),
          cardTheme: CardThemeData(
            color: _surface,
            elevation: 0,
            shape:
                RoundedRectangleBorder(borderRadius: BorderRadius.circular(20)),
          ),
          inputDecorationTheme: InputDecorationTheme(
            filled: true,
            fillColor: const Color(0xFF202B42),
            border: OutlineInputBorder(
              borderRadius: BorderRadius.circular(14),
              borderSide: BorderSide.none,
            ),
          ),
        ),
        builder: (context, child) => Directionality(
          textDirection: TextDirection.rtl,
          child: child ?? const SizedBox.shrink(),
        ),
        home: const AdminHomePage(),
      );
}

class AdminHomePage extends StatefulWidget {
  const AdminHomePage({super.key});

  @override
  State<AdminHomePage> createState() => _AdminHomePageState();
}

class _AdminHomePageState extends State<AdminHomePage>
    with WidgetsBindingObserver {
  static const _secure = FlutterSecureStorage();
  static final _appAuth = FlutterAppAuth();
  static const _cacheWorkspace = 'barq_admin_workspace_cache';
  static const _cacheTasks = 'barq_admin_tasks_cache';
  static const _cacheApprovals = 'barq_admin_approvals_cache';
  static const _cacheAudit = 'barq_admin_audit_cache';
  static const _outboxKey = 'barq_admin_task_outbox';
  static const _cacheSavedAtKey = 'barq_admin_cache_saved_at';

  String _apiBase = '';
  String _token = '';
  String _refreshToken = '';
  String _sessionId = '';
  String _activationCode = '';
  Future<bool>? _refreshFuture;
  String _connectionMessage = 'غير متصل';
  Map<String, dynamic> _workspace = {};
  List<AdminTask> _tasks = [];
  List<AdminApproval> _approvals = [];
  List<Map<String, dynamic>> _auditEvents = [];
  final TextEditingController _auditSearchController = TextEditingController();
  int _auditPage = 1;
  int _auditTotalPages = 1;
  int _auditTotal = 0;
  bool _auditLoading = false;
  String _auditError = '';
  List<Map<String, dynamic>> _platformUsers = [];
  List<Map<String, dynamic>> _platformGroups = [];
  Map<String, dynamic> _platformOverview = {};
  Map<String, dynamic> _platformConfiguration = {};
  bool _configurationLoading = false;
  String _configurationError = '';
  int _configurationRequestVersion = 0;
  Map<String, dynamic> _platformHealth = {};
  bool _healthLoading = false;
  String _healthError = '';
  int _healthRequestVersion = 0;
  List<Map<String, dynamic>> _platformIncidents = [];
  bool _incidentsLoading = false;
  String _incidentsError = '';
  int _incidentsRequestVersion = 0;
  List<Map<String, dynamic>> _brainDiagnoses = [];
  List<Map<String, dynamic>> _brainEvidenceIncidents = [];
  bool _brainDiagnosesLoading = false;
  String _brainDiagnosesError = '';
  int _brainDiagnosesRequestVersion = 0;
  List<LaunchReadinessItem> _launchReadinessItems = [];
  bool _launchReadinessLoading = false;
  String _launchReadinessError = '';
  int _launchReadinessRequestVersion = 0;
  List<GrowthMetric> _growthMetrics = [];
  List<Map<String, dynamic>> _growthFeedback = [];
  List<Map<String, dynamic>> _growthExperiments = [];
  bool _growthFeedbackLoading = false;
  bool _growthExperimentsLoading = false;
  String _growthFeedbackError = '';
  String _growthExperimentsError = '';

  bool _growthMetricsLoading = false;
  String _growthMetricsError = '';
  int _growthMetricsRequestVersion = 0;
  List<CampaignDraft> _campaignDrafts = [];
  bool _campaignDraftsLoading = false;
  String _campaignDraftsError = '';
  int _campaignDraftsRequestVersion = 0;
  bool _overviewLoading = false;
  String _overviewError = '';
  int _overviewRequestVersion = 0;
  final TextEditingController _groupsSearchController = TextEditingController();
  int _groupsTotal = 0;
  int _groupsPage = 1;
  int _groupsTotalPages = 0;
  int _groupsRequestVersion = 0;
  bool _groupsLoading = false;
  String _groupsError = '';
  final TextEditingController _usersSearchController = TextEditingController();
  int _usersTotal = 0;
  int _usersPage = 1;
  int _usersTotalPages = 0;
  int _usersRequestVersion = 0;
  bool _usersLoading = false;
  String _usersError = '';
  int _tab = 0;
  bool _loading = true;
  bool _online = false;
  bool _syncing = false;
  String? _cacheSavedAt;
  Timer? _outboxRetryTimer;
  int _outboxRetryAttempt = 0;
  Map<String, dynamic> _platformSchedule = {
    'enabled': false,
    'intervalMinutes': 60,
    'lastStatus': 'unknown',
  };
  bool _platformScheduleLoading = false;
  String _platformScheduleError = '';
  int _platformScheduleRequestVersion = 0;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _load();
  }

  @override
  void dispose() {
    _outboxRetryTimer?.cancel();
    WidgetsBinding.instance.removeObserver(this);
    _usersSearchController.dispose();
    _groupsSearchController.dispose();
    _auditSearchController.dispose();
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed) _load();
  }

  String get _base => _apiBase.endsWith('/')
      ? _apiBase.substring(0, _apiBase.length - 1)
      : _apiBase;

  void _invalidatePlatformRequests() {
    _overviewRequestVersion++;
    _configurationRequestVersion++;
    _healthRequestVersion++;
    _incidentsRequestVersion++;
    _usersRequestVersion++;
    _groupsRequestVersion++;
  }

  void _clearPlatformData() {
    _invalidatePlatformRequests();
    _platformOverview = {};
    _platformConfiguration = {};
    _configurationLoading = false;
    _configurationError = '';
    _platformHealth = {};
    _healthLoading = false;
    _healthError = '';
    _platformIncidents = [];
    _incidentsLoading = false;
    _incidentsError = '';
    _brainDiagnosesRequestVersion++;
    _brainDiagnoses = [];
    _brainEvidenceIncidents = [];
    _brainDiagnosesLoading = false;
    _brainDiagnosesError = '';
    _launchReadinessItems = [];
    _launchReadinessLoading = false;
    _launchReadinessError = '';
    _launchReadinessRequestVersion++;
    _growthMetrics = [];
    _growthFeedback = [];
    _growthExperiments = [];
    _growthFeedbackLoading = false;
    _growthExperimentsLoading = false;
    _growthFeedbackError = '';
    _growthExperimentsError = '';

    _growthMetricsLoading = false;
    _growthMetricsError = '';
    _growthMetricsRequestVersion++;
    _campaignDrafts = [];
    _campaignDraftsLoading = false;
    _campaignDraftsError = '';
    _campaignDraftsRequestVersion++;
    _overviewLoading = false;
    _overviewError = '';
    _platformUsers = [];
    _usersTotal = 0;
    _usersPage = 1;
    _usersTotalPages = 0;
    _usersLoading = false;
    _usersError = '';
    _platformGroups = [];
    _groupsTotal = 0;
    _groupsPage = 1;
    _groupsTotalPages = 0;
    _groupsLoading = false;
    _groupsError = '';
  }

  Map<String, String> get _headers => {
        'Authorization': 'Bearer $_token',
        'Content-Type': 'application/json',
      };

  Future<void> _load() async {
    final prefs = await SharedPreferences.getInstance();
    _apiBase = prefs.getString('barq_admin_api_base') ?? '';
    _token = await _secure.read(key: 'barq_admin_owner_token') ?? '';
    _refreshToken = await _secure.read(key: 'barq_admin_refresh_token') ?? '';
    _sessionId = await _secure.read(key: 'barq_admin_session_id') ?? '';
    _activationCode =
        await _secure.read(key: 'barq_admin_activation_code') ?? '';
    _readCache(prefs);
    _mergeOutboxDrafts(prefs);
    if (_apiBase.isEmpty || _token.isEmpty) {
      _clearPlatformData();
      if (mounted)
        setState(() {
          _platformOverview = {};
          _platformUsers = [];
          _platformGroups = [];
          _loading = false;
          _online = false;
          _connectionMessage = _apiBase.isEmpty
              ? 'أدخل عنوان خادم الإدارة'
              : 'سجّل الدخول بحساب المالك عبر Google';
        });
      return;
    }
    if (!isValidAdminApiBase(_apiBase)) {
      if (mounted)
        setState(() {
          _loading = false;
          _online = false;
          _connectionMessage = 'عنوان الخادم غير آمن؛ استخدم HTTPS صحيحًا';
        });
      return;
    }
    if (mounted)
      setState(() {
        _loading = true;
        _connectionMessage = 'جارٍ المزامنة';
      });
    try {
      await _syncOutbox(prefs);
      var workspaceResponse = await http
          .get(Uri.parse(_base + '/v1/workspace'), headers: _headers)
          .timeout(const Duration(seconds: 18));
      if (workspaceResponse.statusCode == 401 && await _refreshSession()) {
        workspaceResponse = await http
            .get(Uri.parse(_base + '/v1/workspace'), headers: _headers)
            .timeout(const Duration(seconds: 18));
      }
      if (workspaceResponse.statusCode == 401) {
        throw Exception('انتهت جلسة المالك؛ سجّل الدخول مجددًا عبر Google');
      }
      if (workspaceResponse.statusCode != 200) {
        throw Exception(
          'تعذر تحميل مساحة العمل (' +
              workspaceResponse.statusCode.toString() +
              ')',
        );
      }
      final workspaceData =
          jsonDecode(workspaceResponse.body) as Map<String, dynamic>;
      final taskData = await _getJson('/v1/tasks');
      final approvalData = await _getJson('/v1/approvals');
      final auditData = await _getJson('/v1/audit');
      _workspace = Map<String, dynamic>.from(
        workspaceData['workspace'] as Map? ?? {},
      );
      _tasks = (taskData['tasks'] as List? ?? [])
          .whereType<Map>()
          .map((item) => AdminTask.fromJson(Map<String, dynamic>.from(item)))
          .toList();
      _mergeOutboxDrafts(prefs);
      _approvals = (approvalData['approvals'] as List? ?? [])
          .whereType<Map>()
          .map(
            (item) => AdminApproval.fromJson(Map<String, dynamic>.from(item)),
          )
          .toList();
      _auditEvents = (auditData['events'] as List? ?? [])
          .whereType<Map>()
          .map((item) => Map<String, dynamic>.from(item))
          .toList();
      _auditPage = (auditData['page'] as num?)?.toInt() ?? 1;
      _auditTotalPages = (auditData['totalPages'] as num?)?.toInt() ?? 1;
      _auditTotal =
          (auditData['total'] as num?)?.toInt() ?? _auditEvents.length;
      await prefs.setString(_cacheWorkspace, jsonEncode(_workspace));
      await prefs.setString(
        _cacheTasks,
        jsonEncode(_tasks.map((task) => task.toJson()).toList()),
      );
      await prefs.setString(
        _cacheApprovals,
        jsonEncode(approvalData['approvals'] ?? []),
      );
      await prefs.setString(_cacheAudit, jsonEncode(_auditEvents));
      _cacheSavedAt = DateTime.now().toUtc().toIso8601String();
      await prefs.setString(_cacheSavedAtKey, _cacheSavedAt!);
      _online = true;
      _connectionMessage = 'متصل ومتزامن';
    } catch (error) {
      _online = false;
      _connectionMessage = error.toString().replaceFirst('Exception: ', '');
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  void _readCache(SharedPreferences prefs) {
    _cacheSavedAt = prefs.getString(_cacheSavedAtKey);
    try {
      final workspace = prefs.getString(_cacheWorkspace);
      if (workspace != null)
        _workspace = Map<String, dynamic>.from(jsonDecode(workspace) as Map);
      final tasks = prefs.getString(_cacheTasks);
      if (tasks != null) {
        _tasks = (jsonDecode(tasks) as List)
            .whereType<Map>()
            .map((item) => AdminTask.fromJson(Map<String, dynamic>.from(item)))
            .toList();
      }
      final audit = prefs.getString(_cacheAudit);
      if (audit != null)
        _auditEvents = (jsonDecode(audit) as List)
            .whereType<Map>()
            .map((item) => Map<String, dynamic>.from(item))
            .toList();
      final approvals = prefs.getString(_cacheApprovals);
      if (approvals != null) {
        _approvals = (jsonDecode(approvals) as List)
            .whereType<Map>()
            .map(
              (item) => AdminApproval.fromJson(Map<String, dynamic>.from(item)),
            )
            .toList();
      }
    } catch (_) {
      // The server remains authoritative if a local cache is damaged.
    }
  }

  void _mergeOutboxDrafts(SharedPreferences prefs) {
    try {
      final raw = prefs.getString(_outboxKey);
      if (raw == null) return;
      final pending = normalizeOutboxDrafts(
        (jsonDecode(raw) as List)
            .whereType<Map>()
            .map((item) => Map<String, dynamic>.from(item))
            .toList(),
      );
      _tasks = mergeOutboxDrafts(_tasks, pending);
    } catch (_) {
      // Ignore malformed local drafts; keep the server/cache snapshot usable.
    }
  }

  Future<Map<String, dynamic>> _getJson(String path) async {
    var response = await http
        .get(Uri.parse(_base + path), headers: _headers)
        .timeout(const Duration(seconds: 18));
    if (response.statusCode == 401 && await _refreshSession()) {
      response = await http
          .get(Uri.parse(_base + path), headers: _headers)
          .timeout(const Duration(seconds: 18));
    }
    if (response.statusCode != 200) {
      throw Exception(
        'تعذر تحميل البيانات (' + response.statusCode.toString() + ')',
      );
    }
    return Map<String, dynamic>.from(jsonDecode(response.body) as Map);
  }

  Future<void> _loadPlatformSchedule() async {
    final requestVersion = ++_platformScheduleRequestVersion;
    if (_token.isEmpty) {
      if (!mounted) return;
      setState(() {
        _platformScheduleLoading = false;
        _platformScheduleError = 'سجّل الدخول بحساب المالك لإعداد الجدولة';
      });
      return;
    }
    setState(() {
      _platformScheduleLoading = true;
      _platformScheduleError = '';
    });
    try {
      final data = await _getJson('/v1/platform/schedule');
      if (!mounted || requestVersion != _platformScheduleRequestVersion) return;
      setState(() {
        _platformSchedule = Map<String, dynamic>.from(
          data['schedule'] as Map? ?? const {},
        );
      });
    } catch (error) {
      if (!mounted || requestVersion != _platformScheduleRequestVersion) return;
      setState(() => _platformScheduleError =
          error.toString().replaceFirst('Exception: ', ''));
    } finally {
      if (mounted && requestVersion == _platformScheduleRequestVersion) {
        setState(() => _platformScheduleLoading = false);
      }
    }
  }

  Future<void> _savePlatformSchedule(
      {bool? enabled, int? intervalMinutes}) async {
    final nextEnabled = enabled ?? (_platformSchedule['enabled'] == true);
    final nextInterval =
        intervalMinutes ?? (_platformSchedule['intervalMinutes'] as int? ?? 60);
    setState(() {
      _platformScheduleLoading = true;
      _platformScheduleError = '';
    });
    try {
      final result = await http
          .put(
            Uri.parse(_base + '/v1/platform/schedule'),
            headers: _headers,
            body: jsonEncode({
              'enabled': nextEnabled,
              'intervalMinutes': nextInterval,
            }),
          )
          .timeout(const Duration(seconds: 18));
      if (result.statusCode == 401 && await _refreshSession()) {
        return await _savePlatformSchedule(
          enabled: nextEnabled,
          intervalMinutes: nextInterval,
        );
      }
      if (result.statusCode != 200) {
        throw Exception('تعذر حفظ إعدادات الجدولة');
      }
      final data = jsonDecode(result.body) as Map<String, dynamic>;
      if (!mounted) return;
      setState(() {
        _platformSchedule = {
          ..._platformSchedule,
          ...Map<String, dynamic>.from(data['schedule'] as Map? ?? const {}),
          'enabled': nextEnabled,
          'intervalMinutes': nextInterval,
        };
      });
    } catch (error) {
      if (mounted) {
        setState(() => _platformScheduleError =
            error.toString().replaceFirst('Exception: ', ''));
      }
    } finally {
      if (mounted) setState(() => _platformScheduleLoading = false);
    }
  }

  Widget _platformScheduleView() => ListView(
        padding: const EdgeInsets.fromLTRB(16, 12, 16, 100),
        children: [
          const Text(
            'جدولة المراقبة والمزامنة',
            style: TextStyle(fontSize: 21, fontWeight: FontWeight.w800),
          ),
          const SizedBox(height: 8),
          const Text(
            'تعمل الفحوص السحابية أثناء إغلاق الهاتف إذا كانت خدمة الخادم والجدولة متاحة. الهاتف غير المتصل يعرض آخر نسخة محفوظة ولا يتلقى تحديثات لحظية.',
            style: TextStyle(color: Colors.white60, fontSize: 12, height: 1.5),
          ),
          const SizedBox(height: 12),
          if (_platformScheduleLoading) const LinearProgressIndicator(),
          if (_platformScheduleError.isNotEmpty)
            _emptyState('تعذر تحميل إعدادات الجدولة', _platformScheduleError),
          Card(
            child: SwitchListTile(
              title: const Text('تشغيل الفحوص الدورية'),
              subtitle: const Text('متوقفة افتراضيًا، ويمكن إيقافها في أي وقت'),
              value: _platformSchedule['enabled'] == true,
              onChanged: _platformScheduleLoading || _token.isEmpty
                  ? null
                  : (value) => _savePlatformSchedule(enabled: value),
            ),
          ),
          Card(
            child: Padding(
              padding: const EdgeInsets.all(16),
              child: DropdownButtonFormField<int>(
                initialValue:
                    (_platformSchedule['intervalMinutes'] as int?) ?? 60,
                decoration: const InputDecoration(
                  labelText: 'الفاصل بين الفحوص',
                  border: OutlineInputBorder(),
                ),
                items: const [
                  DropdownMenuItem(value: 15, child: Text('كل 15 دقيقة')),
                  DropdownMenuItem(value: 30, child: Text('كل 30 دقيقة')),
                  DropdownMenuItem(value: 60, child: Text('كل ساعة')),
                  DropdownMenuItem(value: 240, child: Text('كل 4 ساعات')),
                  DropdownMenuItem(value: 1440, child: Text('كل 24 ساعة')),
                ],
                onChanged: _platformScheduleLoading || _token.isEmpty
                    ? null
                    : (value) {
                        if (value != null) {
                          _savePlatformSchedule(intervalMinutes: value);
                        }
                      },
              ),
            ),
          ),
          ListTile(
            title: const Text('آخر نتيجة'),
            subtitle: Text(
              (_platformSchedule['lastStatus'] ?? 'unknown').toString(),
            ),
          ),
          ListTile(
            title: const Text('آخر اكتمال'),
            subtitle: Text(
              (_platformSchedule['lastCompletedAt'] ?? 'لم يبدأ بعد')
                  .toString(),
            ),
          ),
          ListTile(
            title: const Text('الإخفاقات المتتالية'),
            subtitle: Text(
              (_platformSchedule['consecutiveFailures'] ?? 0).toString(),
            ),
          ),
          const Text(
            'حالة ربط الطابور والذكاء الاصطناعي ستظل «غير معروفة» ما لم ينجح فحص فعلي لهما؛ وجود الإعداد وحده لا يثبت الاستجابة.',
            style: TextStyle(color: Colors.white54, fontSize: 11, height: 1.5),
          ),
          OutlinedButton.icon(
            onPressed: _platformScheduleLoading ? null : _loadPlatformSchedule,
            icon: const Icon(Icons.refresh),
            label: const Text('تحديث الإعدادات'),
          ),
        ],
      );

  Future<void> _loadPlatformGroups({int page = 1}) async {
    final requestVersion = ++_groupsRequestVersion;
    if (_token.isEmpty) {
      if (mounted) {
        setState(() {
          _groupsLoading = false;
          _groupsError = 'سجّل الدخول بحساب المالك لعرض المجموعات';
        });
      }
      return;
    }
    setState(() {
      _groupsLoading = true;
      _groupsError = '';
    });
    try {
      final query =
          Uri.encodeQueryComponent(_groupsSearchController.text.trim());
      final data = await _getJson('/v1/platform/groups?q=' +
          query +
          '&page=' +
          page.toString() +
          '&pageSize=25');
      if (!mounted || requestVersion != _groupsRequestVersion) return;
      setState(() {
        _platformGroups = (data['groups'] as List? ?? [])
            .whereType<Map>()
            .map((item) => Map<String, dynamic>.from(item))
            .toList();
        _groupsTotal = (data['total'] as num?)?.toInt() ?? 0;
        _groupsPage = (data['page'] as num?)?.toInt() ?? page;
        _groupsTotalPages = (data['totalPages'] as num?)?.toInt() ?? 0;
      });
    } catch (error) {
      if (!mounted || requestVersion != _groupsRequestVersion) return;
      setState(() =>
          _groupsError = error.toString().replaceFirst('Exception: ', ''));
    } finally {
      if (mounted && requestVersion == _groupsRequestVersion) {
        setState(() => _groupsLoading = false);
      }
    }
  }

  Future<void> _loadPlatformOverview() async {
    final requestVersion = ++_overviewRequestVersion;
    if (_token.isEmpty) {
      if (mounted) {
        setState(() {
          _platformOverview = {};
          _overviewLoading = false;
          _overviewError = 'سجّل الدخول بحساب المالك لعرض ملخص المنصة';
          _platformConfiguration = {};
          _configurationLoading = false;
          _configurationError = 'سجّل الدخول بحساب المالك لعرض الإعدادات';
          _platformHealth = {};
          _healthLoading = false;
          _healthError = 'سجّل الدخول بحساب المالك لعرض تشخيص الخدمات';
          _platformIncidents = [];
          _incidentsLoading = false;
          _incidentsError = 'سجّل الدخول بحساب المالك لعرض سجل الحوادث';
        });
      }
      return;
    }
    setState(() {
      _overviewLoading = true;
      _overviewError = '';
    });
    try {
      final data = await _getJson('/v1/platform/overview');
      if (!mounted || requestVersion != _overviewRequestVersion) return;
      setState(() {
        _platformOverview = Map<String, dynamic>.from(data);
      });
      await _loadPlatformConfiguration();
      await _loadPlatformHealth();
      await _loadPlatformIncidents();
    } catch (error) {
      if (!mounted || requestVersion != _overviewRequestVersion) return;
      setState(() =>
          _overviewError = error.toString().replaceFirst('Exception: ', ''));
    } finally {
      if (mounted && requestVersion == _overviewRequestVersion) {
        setState(() => _overviewLoading = false);
      }
    }
  }

  Future<void> _loadPlatformConfiguration() async {
    final requestVersion = ++_configurationRequestVersion;
    if (_token.isEmpty) {
      if (mounted) {
        setState(() {
          _platformConfiguration = {};
          _configurationLoading = false;
          _configurationError = 'سجّل الدخول بحساب المالك لعرض الإعدادات';
        });
      }
      return;
    }
    setState(() {
      _configurationLoading = true;
      _configurationError = '';
    });
    try {
      final data = await _getJson('/v1/platform/configuration');
      if (!mounted || requestVersion != _configurationRequestVersion) return;
      setState(() {
        _platformConfiguration =
            Map<String, dynamic>.from(data['configuration'] as Map? ?? {});
      });
    } catch (error) {
      if (!mounted || requestVersion != _configurationRequestVersion) return;
      setState(() => _configurationError =
          error.toString().replaceFirst('Exception: ', ''));
    } finally {
      if (mounted && requestVersion == _configurationRequestVersion) {
        setState(() => _configurationLoading = false);
      }
    }
  }

  Future<void> _loadPlatformHealth() async {
    final requestVersion = ++_healthRequestVersion;
    if (_token.isEmpty) {
      if (mounted) {
        setState(() {
          _platformHealth = {};
          _healthLoading = false;
          _healthError = 'سجّل الدخول بحساب المالك لعرض تشخيص الخدمات';
        });
      }
      return;
    }
    setState(() {
      _healthLoading = true;
      _healthError = '';
    });
    try {
      final data = await _getJson('/v1/platform/health');
      if (!mounted || requestVersion != _healthRequestVersion) return;
      setState(() {
        _platformHealth = Map<String, dynamic>.from(
          data['health'] as Map? ?? {},
        );
        _platformHealth['correlationId'] = data['correlationId'];
        _platformHealth['collectedAt'] = data['collectedAt'];
      });
    } catch (error) {
      if (!mounted || requestVersion != _healthRequestVersion) return;
      setState(() =>
          _healthError = error.toString().replaceFirst('Exception: ', ''));
    } finally {
      if (mounted && requestVersion == _healthRequestVersion) {
        setState(() => _healthLoading = false);
      }
    }
  }

  Future<void> _loadPlatformIncidents() async {
    final requestVersion = ++_incidentsRequestVersion;
    if (_token.isEmpty) {
      if (mounted) {
        setState(() {
          _platformIncidents = [];
          _incidentsLoading = false;
          _incidentsError = 'سجّل الدخول بحساب المالك لعرض سجل الحوادث';
        });
      }
      return;
    }
    setState(() {
      _incidentsLoading = true;
      _incidentsError = '';
    });
    try {
      final data = await _getJson('/v1/platform/incidents');
      if (!mounted || requestVersion != _incidentsRequestVersion) return;
      final items = data['incidents'] as List? ?? const [];
      setState(() {
        _platformIncidents = items
            .whereType<Map>()
            .map((item) => Map<String, dynamic>.from(item))
            .toList(growable: false);
      });
    } catch (error) {
      if (!mounted || requestVersion != _incidentsRequestVersion) return;
      setState(() =>
          _incidentsError = error.toString().replaceFirst('Exception: ', ''));
    } finally {
      if (mounted && requestVersion == _incidentsRequestVersion) {
        setState(() => _incidentsLoading = false);
      }
    }
  }

  Widget _platformOverviewView() {
    final totals = Map<String, dynamic>.from(
      _platformOverview['totals'] as Map? ?? {},
    );
    final availability = Map<String, dynamic>.from(
      _platformOverview['availability'] as Map? ?? {},
    );
    final health = Map<String, dynamic>.from(
      _platformOverview['health'] as Map? ?? {},
    );
    final bindings = Map<String, dynamic>.from(
      _platformConfiguration['bindings'] as Map? ?? {},
    );
    final ownerAccess = Map<String, dynamic>.from(
      _platformConfiguration['ownerAccess'] as Map? ?? {},
    );
    final healthDetails = Map<String, dynamic>.from(
      _platformHealth['adminDatabase'] as Map? ?? {},
    );
    final aiHealth = Map<String, dynamic>.from(
      _platformHealth['aiBinding'] as Map? ?? {},
    );
    final queueHealth = Map<String, dynamic>.from(
      _platformHealth['taskQueue'] as Map? ?? {},
    );
    final deploymentHealth = Map<String, dynamic>.from(
      _platformHealth['deployment'] as Map? ?? {},
    );
    String healthLabel(dynamic status) {
      switch (status) {
        case 'healthy':
          return 'تم الفحص: تعمل';
        case 'unavailable':
          return 'تعذر الفحص: غير متاحة';
        case 'configured_unverified':
          return 'الإعداد موجود؛ التشغيل غير متحقق';
        case 'not_configured':
          return 'غير مهيأ';
        default:
          return 'غير معروف؛ لا يوجد تحقق';
      }
    }

    String configured(dynamic value) => value == true ? 'مهيأ' : 'غير مهيأ';
    Widget metric(String title, String value, IconData icon) => Card(
          child: ListTile(
            leading: Icon(icon, color: _blue, size: 28),
            title: Text(title),
            subtitle: Text(
              value,
              style: const TextStyle(fontSize: 22, fontWeight: FontWeight.w800),
            ),
          ),
        );
    return ListView(
      padding: const EdgeInsets.all(16),
      children: [
        const Text('إدارة المنصة',
            style: TextStyle(fontSize: 22, fontWeight: FontWeight.w800)),
        const SizedBox(height: 6),
        const Text(
          'ملخص تشغيلي للقراءة فقط من بيانات برق الحالية. لا يعرض محتوى الرسائل أو بيانات الحسابات الخاصة.',
          style: TextStyle(color: Colors.white60, fontSize: 12),
        ),
        const SizedBox(height: 14),
        if (_overviewLoading) const LinearProgressIndicator(),
        if (_overviewError.isNotEmpty)
          _emptyState('تعذر تحميل ملخص المنصة', _overviewError),
        if (_platformOverview.isNotEmpty) ...[
          metric('إجمالي المستخدمين', '${totals['users'] ?? 0}',
              Icons.people_outline),
          metric(
            'إجمالي المجموعات',
            availability['groups'] == true
                ? '${totals['groups'] ?? 0}'
                : 'غير متاح حاليًا',
            Icons.groups_outlined,
          ),
          const SizedBox(height: 8),
          Text(
            'آخر تحديث: ${_platformOverview['collectedAt'] ?? '—'}',
            style: const TextStyle(color: Colors.white54, fontSize: 11),
          ),
        ],
        if (_platformOverview.isNotEmpty) ...[
          const SizedBox(height: 8),
          const Text('سلامة الخدمات',
              style: TextStyle(fontSize: 16, fontWeight: FontWeight.w700)),
          metric(
            'قاعدة بيانات BARQ Admin',
            health['database'] == true ? 'متصلة' : 'غير متاحة',
            Icons.storage_outlined,
          ),
          metric(
            'ربط BARQ Brain',
            health['aiBindingConfigured'] == true
                ? 'مهيأ على الخادم'
                : 'غير مهيأ',
            Icons.psychology_outlined,
          ),
          metric(
            'بيئة التشغيل',
            health['runtimeMode'] == 'shared' ? 'مشتركة' : 'معاينة',
            Icons.cloud_outlined,
          ),
          const Text(
            'حالة ربط BARQ Brain تعني أن إعداد الربط موجود فقط، ولا تثبت وحدها أن خدمة الذكاء الاصطناعي تستجيب.',
            style: TextStyle(color: Colors.white54, fontSize: 11, height: 1.4),
          ),
        ],
        if (_healthLoading) const LinearProgressIndicator(),
        if (_healthError.isNotEmpty)
          _emptyState('تعذر تحميل تشخيص الخدمات', _healthError),
        if (_platformHealth.isNotEmpty) ...[
          const SizedBox(height: 12),
          const Text('تشخيص الخدمات',
              style: TextStyle(fontSize: 16, fontWeight: FontWeight.w700)),
          metric('قاعدة بيانات الإدارة', healthLabel(healthDetails['status']),
              Icons.storage_outlined),
          metric('خدمة BARQ Brain', healthLabel(aiHealth['status']),
              Icons.psychology_outlined),
          metric('طابور المهام', healthLabel(queueHealth['status']),
              Icons.queue_outlined),
          metric('حالة النشر', healthLabel(deploymentHealth['status']),
              Icons.cloud_outlined),
          Text(
            'معرّف التتبع: ' +
                (_platformHealth['correlationId']?.toString() ?? '—'),
            style: const TextStyle(color: Colors.white54, fontSize: 10),
          ),
          Text(
            'آخر فحص: ' + (_platformHealth['collectedAt']?.toString() ?? '—'),
            style: const TextStyle(color: Colors.white54, fontSize: 10),
          ),
          const Text(
            'يتم فحص قاعدة البيانات فعليًا فقط. إعداد الذكاء الاصطناعي والطابور لا يثبت استجابتهما، وحالة النشر تبقى غير معروفة حتى ربط مصدر موثوق.',
            style: TextStyle(color: Colors.white54, fontSize: 11, height: 1.4),
          ),
        ],
        if (_platformConfiguration.isNotEmpty) ...[
          const SizedBox(height: 14),
          const Text('جرد الإعدادات والربط',
              style: TextStyle(fontSize: 16, fontWeight: FontWeight.w700)),
          const Text(
            'يعرض وجود الإعداد فقط دون إظهار أي مفاتيح أو قيم سرية.',
            style: TextStyle(color: Colors.white54, fontSize: 11),
          ),
          if (_configurationLoading) const LinearProgressIndicator(),
          if (_configurationError.isNotEmpty)
            _emptyState('تعذر تحميل جرد الإعدادات', _configurationError),
          metric(
              'قاعدة بيانات الإدارة',
              configured(bindings['adminDatabaseConfigured']),
              Icons.storage_outlined),
          metric(
              'ربط الذكاء الاصطناعي',
              configured(bindings['aiBindingConfigured']),
              Icons.psychology_outlined),
          metric('طابور المهام', configured(bindings['taskQueueConfigured']),
              Icons.queue_outlined),
          metric(
              'متغير مخزن الوسائط',
              configured(bindings['mediaBucketVariableConfigured']),
              Icons.perm_media_outlined),
          metric(
              'هوية المالك',
              configured(ownerAccess['ownerIdentityConfigured']),
              Icons.verified_user_outlined),
          metric(
              'سر التوقيع',
              configured(ownerAccess['signingSecretConfigured']),
              Icons.lock_outline),
        ],
        const SizedBox(height: 14),
        const Text('سجل الحوادث التشغيلية',
            style: TextStyle(fontSize: 16, fontWeight: FontWeight.w700)),
        const Text(
          'يعرض أحداث المهام المتعثرة أو المستعادة ضمن مساحة العمل الحالية، دون محتوى المهام أو تفاصيلها الخاصة.',
          style: TextStyle(color: Colors.white54, fontSize: 11, height: 1.4),
        ),
        if (_incidentsLoading) const LinearProgressIndicator(),
        if (_incidentsError.isNotEmpty)
          _emptyState('تعذر تحميل سجل الحوادث', _incidentsError),
        if (!_incidentsLoading &&
            _incidentsError.isEmpty &&
            _platformIncidents.isEmpty)
          const ListTile(
            leading: Icon(Icons.check_circle_outline),
            title: Text('لا توجد حوادث مسجلة'),
            subtitle:
                Text('لم تُسجل مهام متعثرة أو مستعادة في آخر الأحداث المتاحة.'),
          ),
        for (final incident in _platformIncidents)
          Card(
            child: ListTile(
              leading: Icon(
                incident['status'] == 'recovered'
                    ? Icons.check_circle_outline
                    : Icons.warning_amber_outlined,
                color:
                    incident['status'] == 'recovered' ? _blue : Colors.orange,
              ),
              title: Text(
                incident['status'] == 'recovered'
                    ? 'تمت استعادة المهمة'
                    : 'مهمة تحتاج إلى مراجعة',
              ),
              subtitle: Text(
                'معرّف المهمة: ${incident['taskId'] ?? '—'}\n'
                'آخر حدث: ${incident['lastEvent'] ?? '—'}\n'
                'الوقت: ${incident['occurredAt'] ?? '—'}',
              ),
            ),
          ),
        if (_token.isNotEmpty)
          OutlinedButton.icon(
            onPressed: _incidentsLoading ? null : _loadPlatformIncidents,
            icon: const Icon(Icons.history),
            label: const Text('تحديث سجل الحوادث'),
          ),
        const SizedBox(height: 12),
        if (_token.isNotEmpty)
          OutlinedButton.icon(
            onPressed: _healthLoading ? null : _loadPlatformHealth,
            icon: const Icon(Icons.health_and_safety_outlined),
            label: const Text('فحص الخدمات الآن'),
          ),
        const SizedBox(height: 8),
        OutlinedButton.icon(
          onPressed: _overviewLoading ? null : _loadPlatformOverview,
          icon: const Icon(Icons.refresh),
          label: const Text('تحديث الملخص'),
        ),
        const SizedBox(height: 8),
        const Text(
          'هذه بداية أدوات إدارة المنصة. أي تعديل على الحسابات أو المجموعات أو إعدادات الإنتاج سيظل معطّلًا حتى تُعتمد قواعده وصلاحياته واختباراته.',
          style: TextStyle(color: Colors.white54, fontSize: 12, height: 1.5),
        ),
      ],
    );
  }

  Widget _platformGroupsView() => ListView(
        padding: const EdgeInsets.all(16),
        children: [
          const Text('المجموعات',
              style: TextStyle(fontSize: 22, fontWeight: FontWeight.w800)),
          const SizedBox(height: 6),
          const Text(
              'عرض مجموعات برق الحالية للمتابعة فقط. لا يتم فتح الرسائل أو الوسائط الخاصة.',
              style: TextStyle(color: Colors.white60, fontSize: 12)),
          const SizedBox(height: 16),
          TextField(
            controller: _groupsSearchController,
            textInputAction: TextInputAction.search,
            onSubmitted: (_) => _loadPlatformGroups(page: 1),
            decoration: InputDecoration(
                hintText: 'ابحث باسم المجموعة أو وصفها',
                prefixIcon: const Icon(Icons.search),
                suffixIcon: IconButton(
                    tooltip: 'بحث',
                    onPressed: () => _loadPlatformGroups(page: 1),
                    icon: const Icon(Icons.arrow_forward))),
          ),
          const SizedBox(height: 12),
          Row(children: [
            Text('إجمالي المجموعات: $_groupsTotal',
                style: const TextStyle(color: Colors.white70)),
            const Spacer(),
            IconButton(
                tooltip: 'تحديث',
                onPressed: _groupsLoading
                    ? null
                    : () => _loadPlatformGroups(page: _groupsPage),
                icon: const Icon(Icons.refresh))
          ]),
          if (_groupsLoading) const LinearProgressIndicator(),
          if (_groupsError.isNotEmpty) ...[
            _emptyState('تعذر تحميل المجموعات', _groupsError),
            TextButton(
                onPressed: () => _loadPlatformGroups(page: _groupsPage),
                child: const Text('إعادة المحاولة')),
          ] else if (!_groupsLoading && _platformGroups.isEmpty) ...[
            _emptyState('لا توجد مجموعات', 'لا توجد مجموعات مطابقة للبحث.'),
          ] else ...[
            ..._platformGroups.map((group) => Card(
                    child: ListTile(
                  leading:
                      const CircleAvatar(child: Icon(Icons.groups_outlined)),
                  title: Text(group['name']?.toString() ?? 'مجموعة برق'),
                  subtitle: Text([
                    if ((group['description']?.toString() ?? '')
                        .trim()
                        .isNotEmpty)
                      group['description'].toString(),
                    'المالك: ' +
                        (group['ownerName']?.toString().isNotEmpty == true
                            ? group['ownerName'].toString()
                            : 'غير معروف') +
                        '  •  الأعضاء: ' +
                        (group['memberCount']?.toString() ?? '0'),
                  ].join('\n')),
                  isThreeLine:
                      (group['description']?.toString() ?? '').isNotEmpty,
                  trailing: const Icon(Icons.group_outlined),
                ))),
            Row(mainAxisAlignment: MainAxisAlignment.center, children: [
              IconButton(
                  tooltip: 'الصفحة السابقة',
                  onPressed: _groupsPage > 1 && !_groupsLoading
                      ? () => _loadPlatformGroups(page: _groupsPage - 1)
                      : null,
                  icon: const Icon(Icons.chevron_right)),
              Text(
                  '$_groupsPage / ${_groupsTotalPages == 0 ? 1 : _groupsTotalPages}'),
              IconButton(
                  tooltip: 'الصفحة التالية',
                  onPressed: _groupsPage < _groupsTotalPages && !_groupsLoading
                      ? () => _loadPlatformGroups(page: _groupsPage + 1)
                      : null,
                  icon: const Icon(Icons.chevron_left)),
            ]),
          ],
        ],
      );

  Future<void> _loadPlatformUsers({int page = 1}) async {
    final requestVersion = ++_usersRequestVersion;
    if (_token.isEmpty) {
      if (mounted) {
        setState(() {
          _usersLoading = false;
          _usersError = 'سجّل الدخول بحساب المالك لعرض المستخدمين';
        });
      }
      return;
    }
    setState(() {
      _usersLoading = true;
      _usersError = '';
    });
    try {
      final query =
          Uri.encodeQueryComponent(_usersSearchController.text.trim());
      final data = await _getJson(
        '/v1/platform/users?q=' +
            query +
            '&page=' +
            page.toString() +
            '&pageSize=25',
      );
      if (!mounted || requestVersion != _usersRequestVersion) return;
      setState(() {
        _platformUsers = (data['users'] as List? ?? [])
            .whereType<Map>()
            .map((item) => Map<String, dynamic>.from(item))
            .toList();
        _usersTotal = (data['total'] as num?)?.toInt() ?? 0;
        _usersPage = (data['page'] as num?)?.toInt() ?? page;
        _usersTotalPages = (data['totalPages'] as num?)?.toInt() ?? 0;
      });
    } catch (error) {
      if (!mounted || requestVersion != _usersRequestVersion) return;
      setState(() {
        _usersError = error.toString().replaceFirst('Exception: ', '');
      });
    } finally {
      if (mounted && requestVersion == _usersRequestVersion) {
        setState(() => _usersLoading = false);
      }
    }
  }

  Future<void> _showPlatformUserDetails(String userId) async {
    try {
      final data =
          await _getJson('/v1/platform/users/' + Uri.encodeComponent(userId));
      final user = Map<String, dynamic>.from(data['user'] as Map? ?? {});
      if (!mounted) return;
      await showDialog<void>(
        context: context,
        builder: (dialogContext) => AlertDialog(
          title: const Text('تفاصيل المستخدم'),
          content: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text('الاسم: ' + (user['displayName']?.toString() ?? '—')),
              const SizedBox(height: 8),
              Text('اسم برق: ' + (user['username']?.toString() ?? '—')),
              const SizedBox(height: 8),
              Text('رقم الهاتف: ' + (user['phone']?.toString() ?? 'غير مسجل')),
              const SizedBox(height: 8),
              SelectableText(
                  'معرّف الحساب: ' + (user['id']?.toString() ?? '—')),
            ],
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.of(dialogContext).pop(),
              child: const Text('إغلاق'),
            ),
          ],
        ),
      );
    } catch (error) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
            content: Text(error.toString().replaceFirst('Exception: ', ''))),
      );
    }
  }

  Widget _platformUsersView() => ListView(
        padding: const EdgeInsets.all(16),
        children: [
          const Text(
            'المستخدمون',
            style: TextStyle(fontSize: 22, fontWeight: FontWeight.w800),
          ),
          const SizedBox(height: 6),
          const Text(
            'عرض حسابات BARQ الحالية فقط. أرقام الهاتف مخفية في القائمة وتظهر عند فتح تفاصيل الحساب.',
            style: TextStyle(color: Colors.white60, fontSize: 12),
          ),
          const SizedBox(height: 16),
          TextField(
            controller: _usersSearchController,
            textInputAction: TextInputAction.search,
            onSubmitted: (_) => _loadPlatformUsers(page: 1),
            decoration: InputDecoration(
              hintText: 'ابحث بالاسم أو اسم برق أو رقم الهاتف',
              prefixIcon: const Icon(Icons.search),
              suffixIcon: IconButton(
                tooltip: 'بحث',
                onPressed: () => _loadPlatformUsers(page: 1),
                icon: const Icon(Icons.arrow_forward),
              ),
            ),
          ),
          const SizedBox(height: 12),
          Row(
            children: [
              Text('إجمالي الحسابات: ${_usersTotal}',
                  style: const TextStyle(color: Colors.white70)),
              const Spacer(),
              IconButton(
                tooltip: 'تحديث',
                onPressed: _usersLoading
                    ? null
                    : () => _loadPlatformUsers(page: _usersPage),
                icon: const Icon(Icons.refresh),
              ),
            ],
          ),
          if (_usersLoading) const LinearProgressIndicator(),
          if (_usersError.isNotEmpty) ...[
            const SizedBox(height: 12),
            _emptyState('تعذر تحميل المستخدمين', _usersError),
            TextButton(
              onPressed: () => _loadPlatformUsers(page: _usersPage),
              child: const Text('إعادة المحاولة'),
            ),
          ] else if (!_usersLoading && _platformUsers.isEmpty) ...[
            const SizedBox(height: 12),
            _emptyState(
              'لا توجد نتائج',
              'ابدأ بالبحث أو حدّث القائمة. لا يتم عرض بيانات تجريبية.',
            ),
          ] else ...[
            ..._platformUsers.map((user) => Card(
                  child: ListTile(
                    leading:
                        const CircleAvatar(child: Icon(Icons.person_outline)),
                    title: Text(
                        user['displayName']?.toString().isNotEmpty == true
                            ? user['displayName'].toString()
                            : 'مستخدم BARQ'),
                    subtitle: Text(
                      '@' +
                          (user['username']?.toString() ?? '—') +
                          '  •  ' +
                          (user['phoneMasked']?.toString() ?? 'بدون رقم هاتف'),
                    ),
                    trailing: const Icon(Icons.chevron_left),
                    onTap: () =>
                        _showPlatformUserDetails(user['id'].toString()),
                  ),
                )),
            const SizedBox(height: 8),
            Row(
              mainAxisAlignment: MainAxisAlignment.center,
              children: [
                IconButton(
                  tooltip: 'الصفحة السابقة',
                  onPressed: _usersPage > 1 && !_usersLoading
                      ? () => _loadPlatformUsers(page: _usersPage - 1)
                      : null,
                  icon: const Icon(Icons.chevron_right),
                ),
                Text(
                    '${_usersPage} / ${_usersTotalPages == 0 ? 1 : _usersTotalPages}'),
                IconButton(
                  tooltip: 'الصفحة التالية',
                  onPressed: _usersPage < _usersTotalPages && !_usersLoading
                      ? () => _loadPlatformUsers(page: _usersPage + 1)
                      : null,
                  icon: const Icon(Icons.chevron_left),
                ),
              ],
            ),
          ],
        ],
      );

  Future<bool> _refreshSession() {
    final inFlight = _refreshFuture;
    if (inFlight != null) return inFlight;
    final refresh = _performSessionRefresh();
    _refreshFuture = refresh;
    return refresh.whenComplete(() {
      _refreshFuture = null;
    });
  }

  Future<bool> _performSessionRefresh() async {
    if (_refreshToken.isEmpty || _sessionId.isEmpty || _apiBase.isEmpty)
      return false;
    try {
      final response = await http
          .post(
            Uri.parse(_base + '/v1/auth/refresh'),
            headers: {'Content-Type': 'application/json'},
            body: jsonEncode({
              'sessionId': _sessionId,
              'refreshToken': _refreshToken,
            }),
          )
          .timeout(const Duration(seconds: 18));
      if (response.statusCode == 401 || response.statusCode == 403) {
        await _secure.delete(key: 'barq_admin_owner_token');
        await _secure.delete(key: 'barq_admin_refresh_token');
        await _secure.delete(key: 'barq_admin_session_id');
        await _secure.delete(key: 'barq_admin_activation_code');
        _token = '';
        _refreshToken = '';
        _sessionId = '';
        _clearPlatformData();
        if (mounted) {
          setState(() {});
        }
        return false;
      }
      if (response.statusCode != 200) return false;
      final data = Map<String, dynamic>.from(jsonDecode(response.body) as Map);
      final nextAccess = (data['accessToken'] ?? '').toString();
      final nextRefresh = (data['refreshToken'] ?? '').toString();
      if (nextAccess.isEmpty || nextRefresh.isEmpty) return false;
      _token = nextAccess;
      _refreshToken = nextRefresh;
      await _secure.write(key: 'barq_admin_owner_token', value: _token);
      await _secure.write(
        key: 'barq_admin_refresh_token',
        value: _refreshToken,
      );
      return true;
    } catch (_) {
      return false;
    }
  }

  Future<void> _loginWithGoogle() async {
    if (!isValidAdminApiBase(_apiBase)) {
      if (mounted)
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(
            content: Text(
              'أدخل عنوان خادم BARQ Admin من إعدادات الاتصال أولًا',
            ),
          ),
        );
      return;
    }
    if (_googleOidcClientId.isEmpty) {
      if (mounted)
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(
            content: Text(
              'لم يُضبط Google OAuth Client ID في نسخة التطبيق بعد',
            ),
          ),
        );
      return;
    }
    try {
      final nonce = createOidcNonce();
      final redirectUri = googleOidcRedirectUri(_googleOidcClientId);
      final result = await _appAuth.authorizeAndExchangeCode(
        AuthorizationTokenRequest(
          _googleOidcClientId,
          redirectUri,
          issuer: 'https://accounts.google.com',
          scopes: const ['openid', 'email', 'profile'],
          nonce: nonce,
        ),
      );
      final idToken = result.idToken;
      if (idToken == null || idToken.isEmpty) {
        throw Exception('لم يُرجع Google إثبات هوية صالحًا');
      }
      final response = await http
          .post(
            Uri.parse(_base + '/v1/auth/exchange'),
            headers: {'Content-Type': 'application/json'},
            body: jsonEncode({
              'idToken': idToken,
              'nonce': nonce,
              'deviceName': Platform.isIOS
                  ? 'BARQ Admin — iPhone'
                  : 'BARQ Admin — Android',
              'platform': Platform.isIOS ? 'ios' : 'android',
            }),
          )
          .timeout(const Duration(seconds: 25));
      final data = Map<String, dynamic>.from(jsonDecode(response.body) as Map);
      if (response.statusCode != 200) {
        throw Exception(
          data['error'] == 'identity_verification_failed'
              ? 'رفض الخادم إثبات Google؛ تحقق من حساب المالك وإعدادات Preview'
              : 'تعذر إنشاء جلسة الإدارة (' +
                  response.statusCode.toString() +
                  ')',
        );
      }
      _token = (data['accessToken'] ?? '').toString();
      _refreshToken = (data['refreshToken'] ?? '').toString();
      _sessionId = (data['sessionId'] ?? '').toString();
      if (_token.isEmpty || _refreshToken.isEmpty || _sessionId.isEmpty) {
        throw Exception('استجابة إنشاء الجلسة غير مكتملة');
      }
      await _secure.write(key: 'barq_admin_owner_token', value: _token);
      await _secure.write(
        key: 'barq_admin_refresh_token',
        value: _refreshToken,
      );
      await _secure.write(key: 'barq_admin_session_id', value: _sessionId);
      await _load();
    } catch (error) {
      if (mounted)
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
            content: Text(error.toString().replaceFirst('Exception: ', '')),
          ),
        );
    }
  }

  Future<void> _rotateActivationCode() async {
    if (_token.isEmpty || !isValidAdminApiBase(_apiBase)) return;
    try {
      final response = await http
          .post(
            Uri.parse(_base + '/v1/auth/activation-code/rotate'),
            headers: _headers,
          )
          .timeout(const Duration(seconds: 20));
      final data = Map<String, dynamic>.from(jsonDecode(response.body) as Map);
      if (response.statusCode != 200 ||
          (data['code'] ?? '').toString().isEmpty) {
        throw Exception('تعذر إنشاء رمز التفعيل');
      }
      _activationCode = data['code'].toString();
      await _secure.write(
        key: 'barq_admin_activation_code',
        value: _activationCode,
      );
      if (mounted) setState(() {});
    } catch (error) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text(error.toString())),
        );
      }
    }
  }

  Future<void> _revokeActivationCode() async {
    try {
      final response = await http
          .post(
            Uri.parse(_base + '/v1/auth/activation-code/revoke'),
            headers: _headers,
          )
          .timeout(const Duration(seconds: 20));
      if (response.statusCode != 200) {
        throw Exception('تعذر إلغاء رمز التفعيل');
      }
      _activationCode = '';
      await _secure.delete(key: 'barq_admin_activation_code');
      if (mounted) setState(() {});
    } catch (error) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text(error.toString())),
        );
      }
    }
  }

  Future<void> _activateWithCode(String rawCode) async {
    if (!isValidAdminApiBase(_apiBase)) return;
    final code = rawCode.toUpperCase().replaceAll(RegExp(r'[\s-]'), '');
    if (!RegExp(r'^[A-F0-9]{48}$').hasMatch(code)) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('رمز التفعيل غير مكتمل')),
      );
      return;
    }
    try {
      final response = await http
          .post(
            Uri.parse(_base + '/v1/auth/activate'),
            headers: {'Content-Type': 'application/json'},
            body: jsonEncode({
              'code': code,
              'deviceName': Platform.isIOS
                  ? 'BARQ Admin — iPhone'
                  : 'BARQ Admin — Android',
              'platform': Platform.isIOS ? 'ios' : 'android',
            }),
          )
          .timeout(const Duration(seconds: 25));
      final data = Map<String, dynamic>.from(jsonDecode(response.body) as Map);
      if (response.statusCode != 200) {
        throw Exception(
          response.statusCode == 429
              ? 'محاولات كثيرة؛ انتظر دقيقة'
              : 'رمز التفعيل غير صحيح أو ملغى',
        );
      }
      _token = (data['accessToken'] ?? '').toString();
      _refreshToken = (data['refreshToken'] ?? '').toString();
      _sessionId = (data['sessionId'] ?? '').toString();
      if (_token.isEmpty || _refreshToken.isEmpty || _sessionId.isEmpty) {
        throw Exception('استجابة التفعيل غير مكتملة');
      }
      await _secure.write(key: 'barq_admin_owner_token', value: _token);
      await _secure.write(
          key: 'barq_admin_refresh_token', value: _refreshToken);
      await _secure.write(key: 'barq_admin_session_id', value: _sessionId);
      if (mounted) Navigator.of(context).pop();
      await _load();
    } catch (error) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text(error.toString())),
        );
      }
    }
  }

  Future<void> _showActivationEntry() async {
    final controller = TextEditingController();
    await showDialog<void>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        title: const Text('تفعيل BARQ Admin'),
        content: TextField(
          controller: controller,
          textCapitalization: TextCapitalization.characters,
          autocorrect: false,
          enableSuggestions: false,
          decoration: const InputDecoration(labelText: 'رمز التفعيل'),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(dialogContext),
            child: const Text('إلغاء'),
          ),
          FilledButton(
            onPressed: () => _activateWithCode(controller.text),
            child: const Text('تفعيل'),
          ),
        ],
      ),
    );
    controller.dispose();
  }

  Widget _activationCodeCard() {
    final grouped = _activationCode
        .replaceAllMapped(
          RegExp(r'.{1,6}'),
          (match) => match.group(0)! + ' ',
        )
        .trim();
    return Card(
      child: Padding(
        padding: const EdgeInsets.all(16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            const Text(
              'رمز تفعيل هاتف آخر',
              style: TextStyle(fontWeight: FontWeight.bold),
            ),
            const SizedBox(height: 8),
            const Text(
              'يعمل على أي هاتف تثبّت عليه BARQ Admin حتى تجدده أو تلغيه.',
              style: TextStyle(color: Colors.white70, fontSize: 12),
            ),
            const SizedBox(height: 12),
            if (_activationCode.isEmpty)
              const Text('لم يتم إنشاء رمز بعد', textAlign: TextAlign.center)
            else
              SelectableText(
                grouped,
                textAlign: TextAlign.center,
                style: const TextStyle(
                  fontSize: 17,
                  fontWeight: FontWeight.w800,
                  letterSpacing: 1,
                ),
              ),
            FilledButton.icon(
              onPressed: _rotateActivationCode,
              icon: const Icon(Icons.autorenew),
              label: Text(
                _activationCode.isEmpty ? 'إنشاء رمز التفعيل' : 'تجديد الرمز',
              ),
            ),
            if (_activationCode.isNotEmpty)
              TextButton.icon(
                onPressed: () async {
                  await Clipboard.setData(
                    ClipboardData(text: _activationCode),
                  );
                },
                icon: const Icon(Icons.copy),
                label: const Text('نسخ الرمز'),
              ),
            if (_activationCode.isNotEmpty)
              TextButton(
                onPressed: _revokeActivationCode,
                child: const Text('إلغاء الرمز'),
              ),
          ],
        ),
      ),
    );
  }

  void _cancelOutboxRetry() {
    _outboxRetryTimer?.cancel();
    _outboxRetryTimer = null;
    _outboxRetryAttempt = 0;
  }

  void _scheduleOutboxRetry(SharedPreferences prefs) {
    if (!mounted || _token.isEmpty || _apiBase.isEmpty) return;
    _outboxRetryTimer?.cancel();
    const delays = [30, 60, 120, 300, 600];
    final delay =
        delays[_outboxRetryAttempt.clamp(0, delays.length - 1).toInt()];
    if (_outboxRetryAttempt < delays.length - 1) _outboxRetryAttempt++;
    _outboxRetryTimer = Timer(Duration(seconds: delay), () async {
      _outboxRetryTimer = null;
      if (!mounted || _token.isEmpty || _apiBase.isEmpty) return;
      final before = prefs.getString(_outboxKey);
      await _syncOutbox(prefs);
      final after = prefs.getString(_outboxKey);
      var cleared = false;
      try {
        cleared = before != null &&
            after != null &&
            (jsonDecode(before) as List).isNotEmpty &&
            (jsonDecode(after) as List).isEmpty;
      } catch (_) {
        // Keep malformed or uncertain outbox state for the next safe retry.
      }
      if (cleared && mounted) await _load();
    });
  }

  Future<void> _syncOutbox(SharedPreferences prefs) async {
    if (_syncing) return;
    _syncing = true;
    try {
      final raw = prefs.getString(_outboxKey);
      if (raw == null) {
        _cancelOutboxRetry();
        return;
      }
      final pending = normalizeOutboxDrafts(
        (jsonDecode(raw) as List)
            .whereType<Map>()
            .map((item) => Map<String, dynamic>.from(item))
            .toList(),
      );
      if (pending.isEmpty) {
        _cancelOutboxRetry();
        return;
      }
      final remaining = await retryOutboxDrafts(
        pending,
        (item) async {
          Future<http.Response> sendPendingTask() => http
              .post(
                Uri.parse(_base + '/v1/tasks'),
                headers: {
                  ..._headers,
                  'X-Idempotency-Key': item['idempotencyKey'].toString().trim(),
                },
                body: jsonEncode({
                  'title': item['title'],
                  'description': item['description'],
                  'priority': item['priority'] ?? 'normal',
                }),
              )
              .timeout(const Duration(seconds: 18));
          var response = await sendPendingTask();
          if (response.statusCode == 401 && await _refreshSession()) {
            response = await sendPendingTask();
          }
          return response.statusCode >= 200 && response.statusCode < 300;
        },
      );
      final latestRaw = prefs.getString(_outboxKey);
      final latest = latestRaw == null
          ? <Map<String, dynamic>>[]
          : (jsonDecode(latestRaw) as List)
              .whereType<Map>()
              .map((item) => Map<String, dynamic>.from(item))
              .toList();
      final safeRemaining = mergeOutboxAfterSync(
        attempted: pending,
        remaining: remaining,
        latest: latest,
      );
      await prefs.setString(_outboxKey, jsonEncode(safeRemaining));
      if (safeRemaining.isEmpty) {
        _cancelOutboxRetry();
      } else {
        _scheduleOutboxRetry(prefs);
      }
    } finally {
      _syncing = false;
    }
  }

  Future<void> _createTask(String title, String description) async {
    final cleanTitle = title.trim();
    if (cleanTitle.isEmpty) return;
    final prefs = await SharedPreferences.getInstance();
    final idempotencyKey = DateTime.now().microsecondsSinceEpoch.toString() +
        '-' +
        Random.secure().nextInt(1 << 32).toString();
    final payload = {
      'title': cleanTitle,
      'description': description.trim(),
      'priority': 'normal',
      'idempotencyKey': idempotencyKey,
    };
    if (_online && _apiBase.isNotEmpty && _token.isNotEmpty) {
      try {
        final response = await http
            .post(
              Uri.parse(_base + '/v1/tasks'),
              headers: {..._headers, 'X-Idempotency-Key': idempotencyKey},
              body: jsonEncode({
                'title': cleanTitle,
                'description': description.trim(),
                'priority': 'normal',
              }),
            )
            .timeout(const Duration(seconds: 18));
        if (response.statusCode < 200 || response.statusCode >= 300) {
          throw Exception('تعذر إرسال المهمة');
        }
        await _load();
        return;
      } catch (_) {
        // Save locally and retry synchronization when a connection returns.
      }
    }
    final raw = prefs.getString(_outboxKey);
    final pending = normalizeOutboxDrafts(
      raw == null
          ? <Map<String, dynamic>>[]
          : (jsonDecode(raw) as List)
              .whereType<Map>()
              .map((item) => Map<String, dynamic>.from(item))
              .toList(),
    );
    pending.add(payload);
    await prefs.setString(_outboxKey, jsonEncode(pending));
    if (mounted) {
      setState(() {
        _tasks = [
          AdminTask(
            id: 'local-' + idempotencyKey,
            title: cleanTitle,
            description: description.trim(),
            status: 'draft_offline',
            nextAction: 'سيتم الإرسال عند عودة الاتصال',
          ),
          ..._tasks,
        ];
      });
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(
          content: Text(
            'حُفظت المهمة على هذا الهاتف وستُزامن عند عودة الاتصال',
          ),
        ),
      );
    }
  }

  Future<void> _decideApproval(String id, String status) async {
    try {
      final response = await http
          .patch(
            Uri.parse(_base + '/v1/approvals/' + id),
            headers: _headers,
            body: jsonEncode({'status': status}),
          )
          .timeout(const Duration(seconds: 18));
      if (response.statusCode != 200) throw Exception('تعذر حفظ القرار');
      await _load();
    } catch (error) {
      if (mounted)
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text(error.toString())));
    }
  }

  Future<void> _logout() async {
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        title: const Text('إنهاء جلسة الإدارة؟'),
        content: const Text(
          'سيُحذف رمز الجلسة والبيانات المخزنة محليًا من هذا الهاتف. المهام التي لم تُرسل بعد ستُحذف أيضًا.',
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(dialogContext, false),
            child: const Text('إلغاء'),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(dialogContext, true),
            child: const Text('إنهاء الجلسة'),
          ),
        ],
      ),
    );
    if (confirmed != true) return;
    _cancelOutboxRetry();
    _clearPlatformData();
    final prefs = await SharedPreferences.getInstance();
    if (_sessionId.isNotEmpty &&
        _refreshToken.isNotEmpty &&
        _apiBase.isNotEmpty) {
      try {
        await http
            .post(
              Uri.parse(_base + '/v1/auth/logout'),
              headers: {'Content-Type': 'application/json'},
              body: jsonEncode({
                'sessionId': _sessionId,
                'refreshToken': _refreshToken,
              }),
            )
            .timeout(const Duration(seconds: 8));
      } catch (_) {}
    }
    await _secure.delete(key: 'barq_admin_owner_token');
    await _secure.delete(key: 'barq_admin_refresh_token');
    await _secure.delete(key: 'barq_admin_session_id');
    await _secure.delete(key: 'barq_admin_activation_code');
    for (final key in [
      _cacheWorkspace,
      _cacheTasks,
      _cacheApprovals,
      _cacheAudit,
      _outboxKey,
      _cacheSavedAtKey,
    ]) {
      await prefs.remove(key);
    }
    if (!mounted) return;
    setState(() {
      _apiBase = '';
      _token = '';
      _refreshToken = '';
      _sessionId = '';
      _activationCode = '';
      _cacheSavedAt = null;
      _workspace = {};
      _tasks = [];
      _approvals = [];
      _auditEvents = [];
      _platformOverview = {};
      _platformUsers = [];
      _platformGroups = [];
      _online = false;
      _loading = false;
      _connectionMessage = 'تم إنهاء الجلسة';
      _tab = 0;
    });
  }

  Future<void> _showSettings() async {
    final baseController = TextEditingController(text: _apiBase);
    bool? saved;
    var enteredBase = '';
    try {
      saved = await showModalBottomSheet<bool>(
        context: context,
        isScrollControlled: true,
        backgroundColor: _surface,
        builder: (sheetContext) => Padding(
          padding: EdgeInsets.fromLTRB(
            20,
            20,
            20,
            MediaQuery.of(sheetContext).viewInsets.bottom + 24,
          ),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              const Text(
                'إعداد الاتصال الآمن',
                style: TextStyle(fontSize: 20, fontWeight: FontWeight.bold),
              ),
              const SizedBox(height: 8),
              const Text(
                'عنوان خادم الإدارة فقط. تسجيل الدخول يتم عبر Google ولا تُدخل أي رمز يدويًا.',
              ),
              const SizedBox(height: 16),
              TextField(
                controller: baseController,
                keyboardType: TextInputType.url,
                decoration: const InputDecoration(
                  labelText: 'عنوان خادم BARQ Admin',
                ),
              ),
              const SizedBox(height: 16),
              FilledButton(
                onPressed: () => Navigator.of(sheetContext).pop(true),
                child: const Text('حفظ الاتصال'),
              ),
            ],
          ),
        ),
      );
      enteredBase = baseController.text;
    } finally {
      // Dispose the field controller as soon as the sheet route completes;
      // never keep it alive while the page starts rebuilding/loading.
      baseController.dispose();
    }

    if (!mounted || saved != true) return;

    final base = baseController.text.trim().replaceFirst(RegExp(r'/+

  Future<String> _requestImageAnalysis(
    Uint8List bytes,
    String mimeType,
    String prompt,
  ) async {
    if (_apiBase.isEmpty || _token.isEmpty || !isValidAdminApiBase(_apiBase)) {
      throw Exception('أكمل إعداد اتصال HTTPS وجلسة المالك أولًا');
    }
    if (bytes.isEmpty || bytes.length > 4 * 1024 * 1024) {
      throw Exception('حجم الصورة يجب ألا يتجاوز 4 ميغابايت');
    }
    final response = await http
        .post(
          Uri.parse(_base + '/v1/brain/vision'),
          headers: _headers,
          body: jsonEncode({
            'prompt': prompt.trim().isEmpty
                ? 'حلل هذه الصورة واشرح ما يظهر فيها.'
                : prompt.trim(),
            'image': 'data:' + mimeType + ';base64,' + base64Encode(bytes),
          }),
        )
        .timeout(const Duration(seconds: 90));
    dynamic data;
    try {
      data = jsonDecode(response.body);
    } on FormatException {
      throw Exception(
        'استجابة الخادم غير مفهومة؛ تحقق من اتصال Preview ثم أعد المحاولة',
      );
    }
    if (response.statusCode != 200) {
      final message = data is Map && data['error'] == 'admin_ai_unavailable'
          ? 'خدمة الذكاء الاصطناعي غير مهيأة على الخادم بعد'
          : data is Map && data['error'] == 'vision_model_license_required'
              ? 'يلزم تفعيل اتفاقية ترخيص نموذج الرؤية في حساب Cloudflare قبل استخدام تحليل الصور'
              : data is Map && data['error'] == 'image_too_large'
                  ? 'الصورة أكبر من الحد المسموح'
                  : data is Map && data['error'] == 'invalid_image_or_prompt'
                      ? 'صيغة الصورة غير مدعومة أو لا يطابق محتواها نوعها؛ استخدم JPEG أو PNG أو WebP'
                      : data is Map && data['error'] == 'vision_analysis_failed'
                          ? 'تعذر على نموذج الرؤية تحليل الصورة؛ جرّب صورة أوضح أو أعد المحاولة'
                          : 'تعذر تحليل الصورة (' +
                              response.statusCode.toString() +
                              ')';
      throw Exception(message);
    }
    final answer = data is Map ? (data['answer'] ?? '').toString().trim() : '';
    if (answer.isEmpty) throw Exception('لم يُرجع المساعد نتيجة');
    return answer;
  }

  Future<Uint8List> _requestImageGeneration(String prompt) async {
    if (_apiBase.isEmpty || _token.isEmpty || !isValidAdminApiBase(_apiBase)) {
      throw Exception('أكمل إعداد اتصال HTTPS وجلسة المالك أولًا');
    }
    final response = await http
        .post(
          Uri.parse(_base + '/v1/brain/generate-image'),
          headers: _headers,
          body: jsonEncode({'prompt': prompt.trim()}),
        )
        .timeout(const Duration(seconds: 180));
    dynamic data;
    try {
      data = jsonDecode(response.body);
    } on FormatException {
      throw Exception(
        'استجابة الخادم غير مفهومة؛ تحقق من اتصال Preview ثم أعد المحاولة',
      );
    }
    if (response.statusCode != 200) {
      final message = data is Map && data['error'] == 'admin_ai_unavailable'
          ? 'خدمة الذكاء الاصطناعي غير مهيأة على الخادم بعد'
          : data is Map && data['error'] == 'invalid_image_prompt'
              ? 'اكتب وصفًا للصورة لا يتجاوز 1600 حرف'
              : data is Map &&
                      data['error'] == 'image_generation_model_terms_required'
                  ? 'يلزم قبول شروط نموذج إنشاء الصور في حساب Cloudflare قبل استخدامه'
                  : data is Map && data['error'] == 'image_generation_failed'
                      ? 'تعذر إنشاء الصورة؛ تحقق من تفعيل Workers AI ثم أعد المحاولة'
                      : 'تعذر إنشاء الصورة (' +
                          response.statusCode.toString() +
                          ')';
      throw Exception(message);
    }
    final imageUri = data is Map ? (data['image'] ?? '').toString() : '';
    const prefix = 'data:image/jpeg;base64,';
    if (!imageUri.startsWith(prefix))
      throw Exception('لم يُرجع المساعد ملف صورة صالحًا');
    final bytes = base64Decode(imageUri.substring(prefix.length));
    if (bytes.length < 4 ||
        bytes.length > 8 * 1024 * 1024 ||
        bytes[0] != 0xff ||
        bytes[1] != 0xd8 ||
        bytes[2] != 0xff) {
      throw Exception('ملف الصورة الناتج غير صالح أو يتجاوز الحجم المسموح');
    }
    return bytes;
  }

  Future<void> _showBrainChat() async {
    if (_token.isEmpty || !_online) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(
          content: Text('اتصل بخادم BARQ Admin أولًا لبدء محادثة محفوظة'),
        ),
      );
      return;
    }
    final prefs = await SharedPreferences.getInstance();
    String? conversationId =
        prefs.getString('barq_admin_brain_conversation_id');
    final controller = TextEditingController();
    final messages = <Map<String, String>>[];
    var sending = false;

    if (conversationId != null && conversationId.isNotEmpty) {
      try {
        final history = await _getJson(
          '/v1/brain/conversations/$conversationId/messages',
        );
        for (final item in (history['messages'] as List? ?? const [])) {
          if (item is Map) {
            var content = (item['content'] ?? '').toString();
            final sources = item['sources'];
            if (sources is List && sources.isNotEmpty) {
              final references = sources.whereType<Map>().map((source) {
                final path = (source['sourcePath'] ?? '').toString();
                final revision = (source['sourceRevision'] ?? '').toString();
                return revision.isEmpty
                    ? '• ' + path
                    : '• ' + path + ' @ ' + revision;
              }).join('\\n');
              content += '\\n\\nالمصادر التي استند إليها:\\n' + references;
            }
            messages.add({
              'role': (item['role'] ?? 'assistant').toString(),
              'content': content,
            });
          }
        }
      } catch (_) {
        conversationId = null;
        await prefs.remove('barq_admin_brain_conversation_id');
      }
    }

    await showDialog<void>(
      context: context,
      barrierDismissible: false,
      builder: (dialogContext) => StatefulBuilder(
        builder: (dialogContext, setDialogState) {
          Future<void> sendMessage() async {
            final prompt = controller.text.trim();
            if (prompt.isEmpty || sending) return;
            controller.clear();
            setDialogState(() {
              messages.add({'role': 'user', 'content': prompt});
              sending = true;
            });
            try {
              Future<http.Response> submit() => http
                  .post(
                    Uri.parse(_base + '/v1/brain/chat'),
                    headers: _headers,
                    body: jsonEncode({
                      'message': prompt,
                      if (conversationId != null)
                        'conversationId': conversationId,
                    }),
                  )
                  .timeout(const Duration(seconds: 90));
              var response = await submit();
              if (response.statusCode == 401 && await _refreshSession()) {
                response = await submit();
              }
              final data = Map<String, dynamic>.from(
                jsonDecode(response.body) as Map,
              );
              final returnedConversationId =
                  (data['conversationId'] ?? '').toString();
              if (returnedConversationId.isNotEmpty) {
                conversationId = returnedConversationId;
                await prefs.setString(
                  'barq_admin_brain_conversation_id',
                  returnedConversationId,
                );
              }
              if (response.statusCode != 200) {
                throw Exception(
                  (data['error'] ?? 'تعذر الحصول على رد المساعد').toString(),
                );
              }
              if (conversationId == null || conversationId!.isEmpty) {
                throw Exception('لم يُرجع الخادم رقم المحادثة');
              }
              var answer = (data['answer'] ?? '').toString();
              final sources = data['sources'];
              if (sources is List && sources.isNotEmpty) {
                final references = sources.whereType<Map>().map((source) {
                  final path = (source['sourcePath'] ?? '').toString();
                  final revision = (source['sourceRevision'] ?? '').toString();
                  return revision.isEmpty
                      ? '• ' + path
                      : '• ' + path + ' @ ' + revision;
                }).join('\n');
                answer += '\n\nالمصادر التي استند إليها:\n' + references;
              }
              setDialogState(() {
                messages.add({'role': 'assistant', 'content': answer});
              });
            } catch (error) {
              setDialogState(() {
                messages.add({
                  'role': 'error',
                  'content': error.toString().replaceFirst('Exception: ', ''),
                });
              });
            } finally {
              setDialogState(() => sending = false);
            }
          }

          return Dialog(
            insetPadding: const EdgeInsets.all(12),
            child: SizedBox(
              width: 620,
              height: MediaQuery.of(dialogContext).size.height * .82,
              child: Padding(
                padding: const EdgeInsets.all(14),
                child: Column(
                  children: [
                    Row(
                      children: [
                        const CircleAvatar(
                          backgroundColor: Color(0x332785FF),
                          child: Icon(Icons.auto_awesome, color: _blue),
                        ),
                        const SizedBox(width: 10),
                        const Expanded(
                          child: Text(
                            'محادثة BARQ Brain',
                            style: TextStyle(
                                fontWeight: FontWeight.bold, fontSize: 17),
                          ),
                        ),
                        TextButton(
                          onPressed: sending
                              ? null
                              : () async {
                                  conversationId = null;
                                  messages.clear();
                                  await prefs.remove(
                                      'barq_admin_brain_conversation_id');
                                  setDialogState(() {});
                                },
                          child: const Text('محادثة جديدة'),
                        ),
                        IconButton(
                          onPressed: sending
                              ? null
                              : () => Navigator.pop(dialogContext),
                          icon: const Icon(Icons.close),
                        ),
                      ],
                    ),
                    const Divider(),
                    Expanded(
                      child: messages.isEmpty
                          ? const Center(
                              child: Text(
                                'ابدأ بسؤالي عن برق أو اطلب مني مراجعة مشكلة أو بناء ميزة. سأستند إلى مصادر المشروع المفهرسة وأوضح ما لم أتحقق منه.',
                                textAlign: TextAlign.center,
                              ),
                            )
                          : ListView.builder(
                              itemCount: messages.length,
                              itemBuilder: (context, index) {
                                final item = messages[index];
                                final role = item['role'];
                                final isOwner = role == 'user';
                                final isError = role == 'error';
                                return Align(
                                  alignment: isOwner
                                      ? Alignment.centerLeft
                                      : Alignment.centerRight,
                                  child: Container(
                                    constraints:
                                        const BoxConstraints(maxWidth: 520),
                                    margin:
                                        const EdgeInsets.symmetric(vertical: 5),
                                    padding: const EdgeInsets.all(12),
                                    decoration: BoxDecoration(
                                      color: isError
                                          ? Colors.red.withValues(alpha: .15)
                                          : isOwner
                                              ? _blue.withValues(alpha: .20)
                                              : _surface,
                                      borderRadius: BorderRadius.circular(14),
                                    ),
                                    child:
                                        SelectableText(item['content'] ?? ''),
                                  ),
                                );
                              },
                            ),
                    ),
                    if (sending)
                      const Padding(
                        padding: EdgeInsets.symmetric(vertical: 8),
                        child: Row(
                          children: [
                            SizedBox(
                              width: 16,
                              height: 16,
                              child: CircularProgressIndicator(strokeWidth: 2),
                            ),
                            SizedBox(width: 10),
                            Text('BARQ Brain يراجع سياق المشروع ويكتب الرد...'),
                          ],
                        ),
                      ),
                    const SizedBox(height: 8),
                    TextField(
                      controller: controller,
                      minLines: 1,
                      maxLines: 4,
                      textInputAction: TextInputAction.newline,
                      decoration: const InputDecoration(
                        hintText: 'اكتب رسالتك إلى BARQ Brain...',
                      ),
                    ),
                    const SizedBox(height: 8),
                    SizedBox(
                      width: double.infinity,
                      child: FilledButton.icon(
                        onPressed: sending ? null : sendMessage,
                        icon: const Icon(Icons.send),
                        label: const Text('إرسال'),
                      ),
                    ),
                  ],
                ),
              ),
            ),
          );
        },
      ),
    );
    controller.dispose();
  }

  Future<void> _showImageGeneration() async {
    if (_apiBase.isEmpty || _token.isEmpty) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('اضبط اتصال الخادم وجلسة المالك أولًا')),
      );
      return;
    }
    final promptController = TextEditingController();
    Uint8List? generatedBytes;
    bool busy = false;
    await showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      backgroundColor: _surface,
      builder: (sheetContext) => StatefulBuilder(
        builder: (context, setSheetState) => SafeArea(
          child: Padding(
            padding: EdgeInsets.fromLTRB(
              18,
              18,
              18,
              MediaQuery.of(context).viewInsets.bottom + 20,
            ),
            child: ConstrainedBox(
              constraints: BoxConstraints(
                maxHeight: MediaQuery.of(context).size.height * .86,
              ),
              child: SingleChildScrollView(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    const Text(
                      'إنشاء صورة مع BARQ Brain',
                      style: TextStyle(
                        fontSize: 20,
                        fontWeight: FontWeight.bold,
                      ),
                    ),
                    const SizedBox(height: 8),
                    const Text(
                      'اكتب وصفًا واضحًا للصورة. سيُنشئها المساعد ثم يعرضها هنا لتتمكن من مشاركتها أو إرسالها من هاتفك.',
                      style: TextStyle(color: Colors.white60, fontSize: 12),
                    ),
                    const SizedBox(height: 14),
                    TextField(
                      controller: promptController,
                      maxLines: 4,
                      maxLength: 1600,
                      decoration: const InputDecoration(
                        labelText: 'صف الصورة التي تريد إنشاءها',
                        hintText:
                            'مثال: مشهد سينمائي لمدينة مستقبلية يضيئها البرق الأزرق...',
                      ),
                    ),
                    if (generatedBytes != null) ...[
                      const SizedBox(height: 10),
                      ClipRRect(
                        borderRadius: BorderRadius.circular(16),
                        child: Image.memory(
                          generatedBytes!,
                          fit: BoxFit.contain,
                          height: 300,
                          width: double.infinity,
                        ),
                      ),
                      const SizedBox(height: 10),
                      OutlinedButton.icon(
                        onPressed: () async {
                          try {
                            await Share.shareXFiles([
                              XFile.fromData(
                                generatedBytes!,
                                mimeType: 'image/jpeg',
                                name: 'barq-brain-image.jpg',
                              ),
                            ], text: 'صورة أنشأها BARQ Brain');
                          } catch (error) {
                            if (mounted)
                              ScaffoldMessenger.of(this.context).showSnackBar(
                                SnackBar(
                                  content: Text(
                                    'تعذرت مشاركة الصورة: ' + error.toString(),
                                  ),
                                ),
                              );
                          }
                        },
                        icon: const Icon(Icons.share_outlined),
                        label: const Text('مشاركة الصورة أو إرسالها'),
                      ),
                    ],
                    const SizedBox(height: 12),
                    FilledButton.icon(
                      onPressed: busy
                          ? null
                          : () async {
                              final prompt = promptController.text.trim();
                              if (prompt.isEmpty) {
                                ScaffoldMessenger.of(this.context).showSnackBar(
                                  const SnackBar(
                                    content: Text('اكتب وصف الصورة أولًا'),
                                  ),
                                );
                                return;
                              }
                              setSheetState(() {
                                busy = true;
                                generatedBytes = null;
                              });
                              try {
                                final image = await _requestImageGeneration(
                                  prompt,
                                );
                                if (sheetContext.mounted)
                                  setSheetState(() {
                                    generatedBytes = image;
                                    busy = false;
                                  });
                              } catch (error) {
                                if (sheetContext.mounted)
                                  setSheetState(() => busy = false);
                                if (mounted)
                                  ScaffoldMessenger.of(this.context)
                                      .showSnackBar(
                                    SnackBar(
                                      content: Text(
                                        error.toString().replaceFirst(
                                              'Exception: ',
                                              '',
                                            ),
                                      ),
                                    ),
                                  );
                              }
                            },
                      icon: busy
                          ? const SizedBox(
                              width: 18,
                              height: 18,
                              child: CircularProgressIndicator(strokeWidth: 2),
                            )
                          : const Icon(Icons.auto_awesome),
                      label: Text(
                        busy
                            ? 'جارٍ إنشاء الصورة...'
                            : generatedBytes == null
                                ? 'أنشئ الصورة'
                                : 'أنشئ صورة أخرى',
                      ),
                    ),
                    const SizedBox(height: 8),
                    TextButton(
                      onPressed:
                          busy ? null : () => Navigator.pop(sheetContext),
                      child: const Text('إغلاق'),
                    ),
                  ],
                ),
              ),
            ),
          ),
        ),
      ),
    );
    promptController.dispose();
  }

  Future<void> _showVisionAnalysis() async {
    if (_apiBase.isEmpty || _token.isEmpty) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('اضبط اتصال الخادم وجلسة المالك أولًا')),
      );
      return;
    }
    final picker = ImagePicker();
    final promptController = TextEditingController(
      text: 'حلل الصورة بالتفصيل، واشرح العناصر المهمة وأي نص ظاهر فيها.',
    );
    Uint8List? selectedBytes;
    String selectedMime = 'image/jpeg';
    String selectedName = '';
    bool busy = false;
    String? result;
    await showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      backgroundColor: _surface,
      builder: (sheetContext) => StatefulBuilder(
        builder: (context, setSheetState) => SafeArea(
          child: Padding(
            padding: EdgeInsets.fromLTRB(
              18,
              18,
              18,
              MediaQuery.of(context).viewInsets.bottom + 20,
            ),
            child: ConstrainedBox(
              constraints: BoxConstraints(
                maxHeight: MediaQuery.of(context).size.height * .82,
              ),
              child: SingleChildScrollView(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    const Text(
                      'تحليل صورة مع BARQ Brain',
                      style: TextStyle(
                        fontSize: 20,
                        fontWeight: FontWeight.bold,
                      ),
                    ),
                    const SizedBox(height: 8),
                    const Text(
                      'اختر صورة من المعرض أو التقط صورة بالكاميرا. الحد الأقصى 4 ميغابايت، ولا تُحفظ الصورة على الخادم.',
                      style: TextStyle(color: Colors.white60, fontSize: 12),
                    ),
                    const SizedBox(height: 14),
                    if (selectedBytes == null)
                      Container(
                        height: 150,
                        decoration: BoxDecoration(
                          color: const Color(0xFF202B42),
                          borderRadius: BorderRadius.circular(16),
                        ),
                        child: const Column(
                          mainAxisAlignment: MainAxisAlignment.center,
                          children: [
                            Icon(
                              Icons.add_photo_alternate_outlined,
                              size: 42,
                              color: Colors.white54,
                            ),
                            SizedBox(height: 8),
                            Text(
                              'لم يتم اختيار صورة بعد',
                              style: TextStyle(color: Colors.white60),
                            ),
                          ],
                        ),
                      )
                    else
                      ClipRRect(
                        borderRadius: BorderRadius.circular(14),
                        child: Image.memory(
                          selectedBytes!,
                          height: 210,
                          fit: BoxFit.contain,
                        ),
                      ),
                    if (selectedName.isNotEmpty) ...[
                      const SizedBox(height: 6),
                      Text(
                        selectedName,
                        textAlign: TextAlign.center,
                        style: const TextStyle(
                          fontSize: 11,
                          color: Colors.white54,
                        ),
                      ),
                    ],
                    const SizedBox(height: 10),
                    Row(
                      children: [
                        Expanded(
                          child: OutlinedButton.icon(
                            onPressed: busy
                                ? null
                                : () async {
                                    final file = await picker.pickImage(
                                      source: ImageSource.gallery,
                                      imageQuality: 82,
                                      maxWidth: 1920,
                                      maxHeight: 1920,
                                    );
                                    if (file == null) return;
                                    final bytes = await file.readAsBytes();
                                    final ext =
                                        file.name.toLowerCase().split('.').last;
                                    final mime = ext == 'png'
                                        ? 'image/png'
                                        : ext == 'webp'
                                            ? 'image/webp'
                                            : (ext == 'jpg' || ext == 'jpeg')
                                                ? 'image/jpeg'
                                                : '';
                                    if (mime.isEmpty) {
                                      ScaffoldMessenger.of(this.context)
                                          .showSnackBar(
                                        const SnackBar(
                                          content: Text(
                                            'صيغة الصورة غير مدعومة؛ استخدم JPEG أو PNG أو WebP',
                                          ),
                                        ),
                                      );
                                      return;
                                    }
                                    if (bytes.length > 4 * 1024 * 1024) {
                                      ScaffoldMessenger.of(
                                        this.context,
                                      ).showSnackBar(
                                        const SnackBar(
                                          content: Text(
                                            'اختر صورة لا تتجاوز 4 ميغابايت',
                                          ),
                                        ),
                                      );
                                      return;
                                    }
                                    setSheetState(() {
                                      selectedBytes = bytes;
                                      selectedMime = mime;
                                      selectedName = file.name;
                                    });
                                  },
                            icon: const Icon(Icons.photo_library_outlined),
                            label: const Text('المعرض'),
                          ),
                        ),
                        const SizedBox(width: 8),
                        Expanded(
                          child: OutlinedButton.icon(
                            onPressed: busy
                                ? null
                                : () async {
                                    final file = await picker.pickImage(
                                      source: ImageSource.camera,
                                      imageQuality: 82,
                                      maxWidth: 1920,
                                      maxHeight: 1920,
                                    );
                                    if (file == null) return;
                                    final bytes = await file.readAsBytes();
                                    final ext =
                                        file.name.toLowerCase().split('.').last;
                                    final mime = ext == 'png'
                                        ? 'image/png'
                                        : ext == 'webp'
                                            ? 'image/webp'
                                            : (ext == 'jpg' || ext == 'jpeg')
                                                ? 'image/jpeg'
                                                : '';
                                    if (mime.isEmpty) {
                                      ScaffoldMessenger.of(this.context)
                                          .showSnackBar(
                                        const SnackBar(
                                          content: Text(
                                            'صيغة الصورة غير مدعومة؛ استخدم JPEG أو PNG أو WebP',
                                          ),
                                        ),
                                      );
                                      return;
                                    }
                                    if (bytes.length > 4 * 1024 * 1024) {
                                      ScaffoldMessenger.of(
                                        this.context,
                                      ).showSnackBar(
                                        const SnackBar(
                                          content: Text(
                                            'اختر صورة لا تتجاوز 4 ميغابايت',
                                          ),
                                        ),
                                      );
                                      return;
                                    }
                                    setSheetState(() {
                                      selectedBytes = bytes;
                                      selectedMime = mime;
                                      selectedName = file.name;
                                    });
                                  },
                            icon: const Icon(Icons.camera_alt_outlined),
                            label: const Text('الكاميرا'),
                          ),
                        ),
                      ],
                    ),
                    const SizedBox(height: 12),
                    TextField(
                      controller: promptController,
                      maxLines: 3,
                      maxLength: 2000,
                      decoration: const InputDecoration(
                        labelText: 'ماذا تريد أن تعرف عن الصورة؟',
                      ),
                    ),
                    const SizedBox(height: 14),
                    FilledButton.icon(
                      onPressed: busy || selectedBytes == null
                          ? null
                          : () async {
                              setSheetState(() => busy = true);
                              try {
                                result = await _requestImageAnalysis(
                                  selectedBytes!,
                                  selectedMime,
                                  promptController.text,
                                );
                                if (sheetContext.mounted)
                                  Navigator.pop(sheetContext);
                                if (mounted && result != null) {
                                  await showDialog<void>(
                                    context: this.context,
                                    builder: (dialogContext) => AlertDialog(
                                      title: const Text('نتيجة تحليل الصورة'),
                                      content: SingleChildScrollView(
                                        child: SelectableText(result!),
                                      ),
                                      actions: [
                                        TextButton(
                                          onPressed: () =>
                                              Navigator.pop(dialogContext),
                                          child: const Text('إغلاق'),
                                        ),
                                      ],
                                    ),
                                  );
                                }
                              } catch (error) {
                                setSheetState(() => busy = false);
                                if (mounted)
                                  ScaffoldMessenger.of(this.context)
                                      .showSnackBar(
                                    SnackBar(
                                      content: Text(
                                        error.toString().replaceFirst(
                                              'Exception: ',
                                              '',
                                            ),
                                      ),
                                    ),
                                  );
                              }
                            },
                      icon: busy
                          ? const SizedBox(
                              width: 18,
                              height: 18,
                              child: CircularProgressIndicator(strokeWidth: 2),
                            )
                          : const Icon(Icons.auto_awesome),
                      label: Text(
                        busy ? 'جارٍ تحليل الصورة...' : 'حلّل الصورة',
                      ),
                    ),
                  ],
                ),
              ),
            ),
          ),
        ),
      ),
    );
    promptController.dispose();
  }

  Future<void> _showCreateTask({bool assistant = false}) async {
    final titleController = TextEditingController();
    final descriptionController = TextEditingController();
    final result = await showModalBottomSheet<bool>(
      context: context,
      isScrollControlled: true,
      backgroundColor: _surface,
      builder: (context) => Padding(
        padding: EdgeInsets.fromLTRB(
          20,
          20,
          20,
          MediaQuery.of(context).viewInsets.bottom + 24,
        ),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text(
              assistant ? 'مهمة جديدة إلى BARQ Brain' : 'إضافة مهمة',
              style: const TextStyle(fontSize: 20, fontWeight: FontWeight.bold),
            ),
            const SizedBox(height: 14),
            TextField(
              controller: titleController,
              autofocus: true,
              decoration: InputDecoration(
                labelText: assistant
                    ? 'ما الذي تريد من المساعد إنجازه؟'
                    : 'عنوان المهمة',
              ),
            ),
            const SizedBox(height: 12),
            TextField(
              controller: descriptionController,
              maxLines: 4,
              decoration: const InputDecoration(labelText: 'التفاصيل والسياق'),
            ),
            const SizedBox(height: 16),
            FilledButton(
              onPressed: () => Navigator.pop(context, true),
              child: const Text('حفظ المهمة'),
            ),
          ],
        ),
      ),
    );
    if (result == true) {
      final title = titleController.text.trim();
      final details = descriptionController.text.trim();
      await _createTask(
        assistant && !title.startsWith('BARQ Brain')
            ? 'BARQ Brain: ' + title
            : title,
        details,
      );
    }
    titleController.dispose();
    descriptionController.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(
        title: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            const Text(
              'BARQ Admin',
              style: TextStyle(fontWeight: FontWeight.w800, letterSpacing: .2),
            ),
            Text(
              _connectionMessage,
              style: TextStyle(
                fontSize: 11,
                color: _online ? const Color(0xFF6DD6A4) : Colors.white60,
              ),
            ),
          ],
        ),
        actions: [
          PopupMenuButton<String>(
            tooltip: 'مساحة النمو والإطلاق',
            icon: const Icon(Icons.rocket_launch_outlined),
            onSelected: (value) {
              final target = switch (value) {
                'readiness' => 7,
                'campaigns' => 8,
                _ => 9,
              };
              setState(() => _tab = target);
              if (value == 'readiness') _loadLaunchReadiness();
              if (value == 'campaigns') _loadCampaignDrafts();
              if (value == 'metrics') _loadGrowthMetrics();
            },
            itemBuilder: (context) => const [
              PopupMenuItem(
                value: 'readiness',
                child: Text('جاهزية الإطلاق'),
              ),
              PopupMenuItem(
                value: 'campaigns',
                child: Text('مسودات التسويق'),
              ),
              PopupMenuItem(
                value: 'metrics',
                child: Text('مؤشرات النمو'),
              ),
            ],
          ),
          IconButton(
            tooltip: 'إعدادات الاتصال',
            onPressed: _showSettings,
            icon: const Icon(Icons.settings_outlined),
          ),
          IconButton(
            tooltip: 'الأجهزة',
            onPressed: _token.isEmpty ? null : _showDevices,
            icon: const Icon(Icons.devices_outlined),
          ),
          IconButton(
            tooltip: 'إنهاء الجلسة',
            onPressed: _token.isEmpty ? null : _logout,
            icon: const Icon(Icons.logout),
          ),
          const SizedBox(width: 6),
        ],
      ),
      body: RefreshIndicator(
        onRefresh: _load,
        child: _loading && _tasks.isEmpty
            ? const Center(child: CircularProgressIndicator())
            : IndexedStack(
                index: _tab,
                children: [
                  _dashboard(),
                  _tasksView(),
                  _approvalsView(),
                  _auditView(),
                  _platformUsersView(),
                  _platformGroupsView(),
                  _platformOverviewView(),
                  _launchReadinessView(),
                  _campaignDraftsView(),
                  _growthMetricsView(),
                  _brainDiagnosisView(),
                  _platformScheduleView(),
                ],
              ),
      ),
      floatingActionButton: _tab == 1
          ? FloatingActionButton.extended(
              onPressed: () => _showCreateTask(),
              icon: const Icon(Icons.add),
              label: const Text('مهمة جديدة'),
            )
          : _tab == 0
              ? FloatingActionButton.extended(
                  onPressed: () => _showCreateTask(assistant: true),
                  icon: const Icon(Icons.bolt),
                  label: const Text('اسأل BARQ Brain'),
                )
              : null,
      bottomNavigationBar: NavigationBar(
        selectedIndex: _tab < 7 ? _tab : 0,
        onDestinationSelected: (value) {
          setState(() => _tab = value);
          if (value == 4) _loadPlatformUsers(page: 1);
          if (value == 5) _loadPlatformGroups(page: 1);
          if (value == 6) _loadPlatformOverview();
        },
        destinations: const [
          NavigationDestination(
            icon: Icon(Icons.dashboard_outlined),
            selectedIcon: Icon(Icons.dashboard),
            label: 'الرئيسية',
          ),
          NavigationDestination(icon: Icon(Icons.task_alt), label: 'المهام'),
          NavigationDestination(
            icon: Icon(Icons.verified_user_outlined),
            label: 'الموافقات',
          ),
          NavigationDestination(
            icon: Icon(Icons.receipt_long_outlined),
            label: 'السجل',
          ),
          NavigationDestination(
            icon: Icon(Icons.people_outline),
            selectedIcon: Icon(Icons.people),
            label: 'المستخدمون',
          ),
          NavigationDestination(
            icon: Icon(Icons.groups_outlined),
            selectedIcon: Icon(Icons.groups),
            label: 'المجموعات',
          ),
          NavigationDestination(
            icon: Icon(Icons.admin_panel_settings_outlined),
            selectedIcon: Icon(Icons.admin_panel_settings),
            label: 'إدارة المنصة',
          ),
        ],
      ),
    );
  }

  Future<void> _loadLaunchReadiness() async {
    final requestVersion = ++_launchReadinessRequestVersion;
    if (_token.isEmpty) {
      if (!mounted) return;
      setState(() {
        _launchReadinessItems = defaultLaunchReadinessItems();
        _launchReadinessLoading = false;
        _launchReadinessError = 'سجّل الدخول بحساب المالك لمزامنة لوحة الإطلاق';
      });
      return;
    }
    setState(() {
      _launchReadinessLoading = true;
      _launchReadinessError = '';
    });
    try {
      final data = await _getJson('/v1/launch/readiness');
      if (!mounted || requestVersion != _launchReadinessRequestVersion) return;
      final rawItems = data['items'] as List? ?? const [];
      setState(() {
        _launchReadinessItems = rawItems
            .whereType<Map>()
            .map((item) => LaunchReadinessItem.fromJson(
                  Map<String, dynamic>.from(item),
                ))
            .toList(growable: false);
      });
    } catch (error) {
      if (!mounted || requestVersion != _launchReadinessRequestVersion) return;
      setState(() {
        _launchReadinessError =
            error.toString().replaceFirst('Exception: ', '');
      });
    } finally {
      if (mounted && requestVersion == _launchReadinessRequestVersion) {
        setState(() => _launchReadinessLoading = false);
      }
    }
  }

  Future<void> _editLaunchReadiness(LaunchReadinessItem item) async {
    if (_token.isEmpty || item.id.isEmpty || item.id == 'release_approval')
      return;
    final evidenceController = TextEditingController(text: item.evidence);
    var selectedStatus =
        item.status == LaunchReadinessStatus.ownerApprovalRequired
            ? LaunchReadinessStatus.notStarted.wireValue
            : item.status.wireValue;
    final result = await showDialog<Map<String, String>>(
      context: context,
      builder: (dialogContext) => StatefulBuilder(
        builder: (dialogContext, setDialogState) => AlertDialog(
          title: const Text('تحديث بند جاهزية الإطلاق'),
          content: SingleChildScrollView(
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Text(item.title,
                    style: const TextStyle(fontWeight: FontWeight.bold)),
                const SizedBox(height: 12),
                DropdownButtonFormField<String>(
                  initialValue: selectedStatus,
                  decoration: const InputDecoration(labelText: 'الحالة'),
                  items: [
                    DropdownMenuItem(
                      value: LaunchReadinessStatus.notStarted.wireValue,
                      child: Text(LaunchReadinessStatus.notStarted.label),
                    ),
                    DropdownMenuItem(
                      value: LaunchReadinessStatus.inProgress.wireValue,
                      child: Text(LaunchReadinessStatus.inProgress.label),
                    ),
                    DropdownMenuItem(
                      value: LaunchReadinessStatus.blocked.wireValue,
                      child: Text(LaunchReadinessStatus.blocked.label),
                    ),
                    DropdownMenuItem(
                      value: LaunchReadinessStatus.verified.wireValue,
                      child: Text(LaunchReadinessStatus.verified.label),
                    ),
                  ],
                  onChanged: (value) {
                    if (value != null) {
                      setDialogState(() => selectedStatus = value);
                    }
                  },
                ),
                const SizedBox(height: 12),
                TextField(
                  controller: evidenceController,
                  maxLines: 3,
                  maxLength: 1000,
                  decoration: const InputDecoration(
                    labelText: 'الدليل أو سبب العائق',
                    hintText: 'اكتب مرجع الاختبار أو وصف العائق',
                  ),
                ),
                const Text(
                  'عند اختيار «تم التحقق» يجب إرفاق دليل واضح. هذا لا يوافق على النشر.',
                  style: TextStyle(color: Colors.white60, fontSize: 11),
                ),
              ],
            ),
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.pop(dialogContext),
              child: const Text('إلغاء'),
            ),
            FilledButton(
              onPressed: () {
                final evidence = evidenceController.text.trim();
                if (selectedStatus ==
                        LaunchReadinessStatus.verified.wireValue &&
                    evidence.length < 8) {
                  ScaffoldMessenger.of(context).showSnackBar(
                    const SnackBar(
                      content: Text('أرفق دليلًا لا يقل عن 8 أحرف قبل التحقق'),
                    ),
                  );
                  return;
                }
                Navigator.pop(dialogContext, {
                  'status': selectedStatus,
                  'evidence': evidence,
                });
              },
              child: const Text('حفظ'),
            ),
          ],
        ),
      ),
    );
    evidenceController.dispose();
    if (result == null) return;
    try {
      final response = await http
          .patch(
            Uri.parse(
                _base + '/v1/launch/readiness/' + Uri.encodeComponent(item.id)),
            headers: _headers,
            body: jsonEncode(result),
          )
          .timeout(const Duration(seconds: 18));
      if (response.statusCode != 200) {
        final data = jsonDecode(response.body);
        final error = data is Map ? data['error']?.toString() : null;
        throw Exception(error == 'owner_release_approval_is_separate'
            ? 'اعتماد الإصدار النهائي يحتاج موافقة مستقلة خارج قائمة المتابعة'
            : 'تعذر حفظ بند الجاهزية');
      }
      final data = Map<String, dynamic>.from(jsonDecode(response.body) as Map);
      final updatedItem = LaunchReadinessItem.fromJson(
        Map<String, dynamic>.from(data['item'] as Map),
      );
      if (!mounted) return;
      setState(() {
        _launchReadinessItems = _launchReadinessItems
            .map((current) =>
                current.id == updatedItem.id ? updatedItem : current)
            .toList(growable: false);
      });
    } catch (error) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
            content: Text(error.toString().replaceFirst('Exception: ', '')),
          ),
        );
      }
    }
  }

  Future<void> _initializeLaunchReadiness() async {
    if (_token.isEmpty) {
      await _loadLaunchReadiness();
      return;
    }
    setState(() {
      _launchReadinessLoading = true;
      _launchReadinessError = '';
    });
    try {
      final response = await http
          .post(
            Uri.parse(_base + '/v1/launch/readiness/initialize'),
            headers: _headers,
          )
          .timeout(const Duration(seconds: 18));
      if (response.statusCode != 200) {
        throw Exception(
            'تعذر تهيئة لوحة الإطلاق؛ تحقق من تطبيق تحديث قاعدة البيانات');
      }
      final data = Map<String, dynamic>.from(jsonDecode(response.body) as Map);
      final rawItems = data['items'] as List? ?? const [];
      if (!mounted) return;
      setState(() {
        _launchReadinessItems = rawItems
            .whereType<Map>()
            .map((item) => LaunchReadinessItem.fromJson(
                  Map<String, dynamic>.from(item),
                ))
            .toList(growable: false);
      });
    } catch (error) {
      if (mounted) {
        setState(() => _launchReadinessError =
            error.toString().replaceFirst('Exception: ', ''));
      }
    } finally {
      if (mounted) setState(() => _launchReadinessLoading = false);
    }
  }

  Future<void> _loadGrowthMetrics() async {
    final requestVersion = ++_growthMetricsRequestVersion;
    if (_token.isEmpty) {
      if (!mounted) return;
      setState(() {
        _growthMetrics = [];
        _growthMetricsLoading = false;
        _growthMetricsError = 'سجّل الدخول بحساب المالك لعرض مؤشرات النمو';
      });
      return;
    }
    setState(() {
      _growthMetricsLoading = true;
      _growthMetricsError = '';
    });
    try {
      final data = await _getJson('/v1/launch/growth-metrics');
      if (!mounted || requestVersion != _growthMetricsRequestVersion) return;
      final rawMetrics = data['metrics'] as List? ?? const [];
      setState(() {
        _growthMetrics = rawMetrics
            .whereType<Map>()
            .map((item) => GrowthMetric.fromJson(
                  Map<String, dynamic>.from(item),
                ))
            .toList(growable: false);
      });
      await Future.wait([_loadGrowthFeedback(), _loadGrowthExperiments()]);
    } catch (error) {
      if (!mounted || requestVersion != _growthMetricsRequestVersion) return;
      setState(() => _growthMetricsError =
          error.toString().replaceFirst('Exception: ', ''));
    } finally {
      if (mounted && requestVersion == _growthMetricsRequestVersion) {
        setState(() => _growthMetricsLoading = false);
      }
    }
  }

  Future<void> _loadGrowthFeedback() async {
    if (_token.isEmpty) return;
    setState(() {
      _growthFeedbackLoading = true;
      _growthFeedbackError = '';
    });
    try {
      final data = await _getJson('/v1/launch/feedback');
      if (!mounted) return;
      setState(() {
        _growthFeedback = (data['feedback'] as List? ?? const [])
            .whereType<Map>()
            .map((item) => Map<String, dynamic>.from(item))
            .toList(growable: false);
      });
    } catch (error) {
      if (mounted)
        setState(() => _growthFeedbackError =
            error.toString().replaceFirst('Exception: ', ''));
    } finally {
      if (mounted) setState(() => _growthFeedbackLoading = false);
    }
  }

  Future<void> _loadGrowthExperiments() async {
    if (_token.isEmpty) return;
    setState(() {
      _growthExperimentsLoading = true;
      _growthExperimentsError = '';
    });
    try {
      final data = await _getJson('/v1/launch/experiments');
      if (!mounted) return;
      setState(() {
        _growthExperiments = (data['experiments'] as List? ?? const [])
            .whereType<Map>()
            .map((item) => Map<String, dynamic>.from(item))
            .toList(growable: false);
      });
    } catch (error) {
      if (mounted)
        setState(() => _growthExperimentsError =
            error.toString().replaceFirst('Exception: ', ''));
    } finally {
      if (mounted) setState(() => _growthExperimentsLoading = false);
    }
  }

  Future<void> _createGrowthFeedback() async {
    if (_token.isEmpty) return;
    final titleController = TextEditingController();
    final detailsController = TextEditingController();
    var category = 'product';
    final input = await showDialog<Map<String, String>>(
      context: context,
      builder: (dialogContext) => StatefulBuilder(
        builder: (dialogContext, setDialogState) => AlertDialog(
          title: const Text('تسجيل ملاحظة أو اقتراح'),
          content: SingleChildScrollView(
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                TextField(
                  controller: titleController,
                  maxLength: 160,
                  decoration: const InputDecoration(labelText: 'العنوان'),
                ),
                DropdownButtonFormField<String>(
                  initialValue: category,
                  decoration: const InputDecoration(labelText: 'التصنيف'),
                  items: const [
                    DropdownMenuItem(value: 'product', child: Text('المنتج')),
                    DropdownMenuItem(
                        value: 'usability', child: Text('سهولة الاستخدام')),
                    DropdownMenuItem(
                        value: 'reliability', child: Text('الاعتمادية')),
                    DropdownMenuItem(
                        value: 'marketing', child: Text('التسويق')),
                    DropdownMenuItem(value: 'other', child: Text('أخرى')),
                  ],
                  onChanged: (value) {
                    if (value != null) setDialogState(() => category = value);
                  },
                ),
                TextField(
                  controller: detailsController,
                  maxLength: 4000,
                  maxLines: 5,
                  decoration: const InputDecoration(labelText: 'التفاصيل'),
                ),
              ],
            ),
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.pop(dialogContext),
              child: const Text('إلغاء'),
            ),
            FilledButton(
              onPressed: () {
                if (titleController.text.trim().isEmpty ||
                    detailsController.text.trim().isEmpty) return;
                Navigator.pop(dialogContext, {
                  'title': titleController.text.trim(),
                  'details': detailsController.text.trim(),
                  'category': category,
                });
              },
              child: const Text('حفظ الملاحظة'),
            ),
          ],
        ),
      ),
    );
    titleController.dispose();
    detailsController.dispose();
    if (input == null) return;
    try {
      await http
          .post(
            Uri.parse(_base + '/v1/launch/feedback'),
            headers: _headers,
            body: jsonEncode(input),
          )
          .timeout(const Duration(seconds: 18))
          .then((response) {
        if (response.statusCode != 201) {
          throw Exception('تعذر حفظ الملاحظة');
        }
      });
      await _loadGrowthFeedback();
    } catch (error) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
              content: Text(error.toString().replaceFirst('Exception: ', ''))),
        );
      }
    }
  }

  Future<void> _createGrowthExperiment() async {
    if (_token.isEmpty) return;
    final titleController = TextEditingController();
    final hypothesisController = TextEditingController();
    final metricController = TextEditingController();
    final audienceController = TextEditingController();
    final input = await showDialog<Map<String, String>>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        title: const Text('مسودة تجربة نمو'),
        content: SingleChildScrollView(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              TextField(
                  controller: titleController,
                  maxLength: 160,
                  decoration: const InputDecoration(labelText: 'اسم التجربة')),
              TextField(
                  controller: hypothesisController,
                  maxLength: 2000,
                  maxLines: 3,
                  decoration: const InputDecoration(labelText: 'الفرضية')),
              TextField(
                  controller: metricController,
                  maxLength: 200,
                  decoration: const InputDecoration(labelText: 'مقياس النجاح')),
              TextField(
                  controller: audienceController,
                  maxLength: 500,
                  decoration: const InputDecoration(
                      labelText: 'الجمهور المستهدف (اختياري)')),
            ],
          ),
        ),
        actions: [
          TextButton(
              onPressed: () => Navigator.pop(dialogContext),
              child: const Text('إلغاء')),
          FilledButton(
            onPressed: () {
              if (titleController.text.trim().isEmpty ||
                  hypothesisController.text.trim().isEmpty ||
                  metricController.text.trim().isEmpty) return;
              Navigator.pop(dialogContext, {
                'title': titleController.text.trim(),
                'hypothesis': hypothesisController.text.trim(),
                'successMetric': metricController.text.trim(),
                'audience': audienceController.text.trim(),
              });
            },
            child: const Text('حفظ كمسودة'),
          ),
        ],
      ),
    );
    titleController.dispose();
    hypothesisController.dispose();
    metricController.dispose();
    audienceController.dispose();
    if (input == null) return;
    try {
      final response = await http
          .post(
            Uri.parse(_base + '/v1/launch/experiments'),
            headers: _headers,
            body: jsonEncode(input),
          )
          .timeout(const Duration(seconds: 18));
      if (response.statusCode != 201) throw Exception('تعذر حفظ تجربة النمو');
      await _loadGrowthExperiments();
    } catch (error) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
              content: Text(error.toString().replaceFirst('Exception: ', ''))),
        );
      }
    }
  }

  Future<void> _convertGrowthFeedbackToTask(String feedbackId) async {
    try {
      final response = await http
          .post(
            Uri.parse(_base + '/v1/launch/feedback/convert-task'),
            headers: _headers,
            body: jsonEncode({'feedbackId': feedbackId}),
          )
          .timeout(const Duration(seconds: 18));
      if (response.statusCode != 200)
        throw Exception('تعذر تحويل الملاحظة إلى مهمة');
      await _loadGrowthFeedback();
      await _load();
    } catch (error) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
              content: Text(error.toString().replaceFirst('Exception: ', ''))),
        );
      }
    }
  }

  Widget _growthMetricsView() => ListView(
        padding: const EdgeInsets.fromLTRB(16, 12, 16, 100),
        children: [
          Row(
            children: [
              IconButton(
                tooltip: 'العودة للرئيسية',
                onPressed: () => setState(() => _tab = 0),
                icon: const Icon(Icons.arrow_forward),
              ),
              const Expanded(
                child: Text(
                  'مؤشرات النمو',
                  style: TextStyle(fontSize: 22, fontWeight: FontWeight.w800),
                ),
              ),
              IconButton(
                tooltip: 'تحديث المؤشرات',
                onPressed: _growthMetricsLoading ? null : _loadGrowthMetrics,
                icon: const Icon(Icons.refresh),
              ),
            ],
          ),
          const Text(
            'تعرض هذه الصفحة مؤشرات الاستحواذ والتفعيل والتفاعل والاحتفاظ والإحالات والحملات. لا تُعرض أرقام تقديرية؛ كل قيمة تحتاج مصدرًا موثوقًا وتاريخ تحديث ونطاقًا واضحًا.',
            style: TextStyle(color: Colors.white70, height: 1.5),
          ),
          if (_token.isNotEmpty) ...[
            const SizedBox(height: 12),
            Wrap(
              spacing: 8,
              runSpacing: 8,
              children: [
                FilledButton.icon(
                  onPressed: _createGrowthFeedback,
                  icon: const Icon(Icons.feedback_outlined),
                  label: const Text('تسجيل ملاحظة'),
                ),
                OutlinedButton.icon(
                  onPressed: _createGrowthExperiment,
                  icon: const Icon(Icons.science_outlined),
                  label: const Text('إنشاء تجربة نمو'),
                ),
              ],
            ),
          ],
          if (_growthFeedbackError.isNotEmpty)
            _emptyState('تعذر تحميل الملاحظات', _growthFeedbackError),
          if (_growthFeedbackLoading) const LinearProgressIndicator(),
          if (_growthFeedback.isNotEmpty) ...[
            const SizedBox(height: 14),
            const Text('ملاحظات المستخدمين والتحسين',
                style: TextStyle(fontWeight: FontWeight.bold, fontSize: 16)),
          ],
          for (final item in _growthFeedback)
            Card(
              child: ListTile(
                title: Text((item['title'] ?? '').toString()),
                subtitle: Text(
                  '${item['category']} • ${item['status']}\n${item['details']}',
                  maxLines: 3,
                  overflow: TextOverflow.ellipsis,
                ),
                isThreeLine: true,
                trailing: item['status'] == 'converted_to_task'
                    ? const Icon(Icons.task_alt, color: _gold)
                    : IconButton(
                        tooltip: 'تحويل إلى مهمة',
                        onPressed: () => _convertGrowthFeedbackToTask(
                          (item['id'] ?? '').toString(),
                        ),
                        icon: const Icon(Icons.add_task),
                      ),
              ),
            ),
          if (_growthExperimentsError.isNotEmpty)
            _emptyState('تعذر تحميل التجارب', _growthExperimentsError),
          if (_growthExperimentsLoading) const LinearProgressIndicator(),
          if (_growthExperiments.isNotEmpty) ...[
            const SizedBox(height: 14),
            const Text('تجارب النمو المحفوظة كمسودات',
                style: TextStyle(fontWeight: FontWeight.bold, fontSize: 16)),
          ],
          for (final experiment in _growthExperiments)
            Card(
              child: ListTile(
                leading: const Icon(Icons.science_outlined, color: _blue),
                title: Text((experiment['title'] ?? '').toString()),
                subtitle: Text(
                  '${experiment['hypothesis']}\nمقياس النجاح: ${experiment['successMetric']}',
                  maxLines: 3,
                  overflow: TextOverflow.ellipsis,
                ),
                isThreeLine: true,
                trailing: const Text('مسودة'),
              ),
            ),
          if (_growthMetricsLoading) ...[
            const SizedBox(height: 12),
            const LinearProgressIndicator(),
          ],
          if (_growthMetricsError.isNotEmpty)
            _emptyState('المؤشرات غير متاحة', _growthMetricsError),
          if (_token.isEmpty)
            const Text(
              'سجّل الدخول بحساب المالك لعرض حالة مصادر المؤشرات.',
              style: TextStyle(color: Colors.white60, fontSize: 12),
            ),
          for (final metric in _growthMetrics)
            Card(
              child: ListTile(
                leading: const Icon(Icons.query_stats, color: _blue),
                title: Text(metric.label,
                    style: const TextStyle(fontWeight: FontWeight.bold)),
                subtitle: Text(
                  'القيمة: غير متاحة حتى ربط المصدر الموثوق\n'
                  'المصدر: ${metric.sourceId} (${metric.sourceStatus}) • الفترة: ${metric.periodKey}\n'
                  'النطاق: ${metric.scope} • الثقة: ${metric.confidence}\n'
                  'آخر تحديث: ${metric.observedAt ?? 'لا توجد بيانات بعد'}',
                  style: const TextStyle(height: 1.5, fontSize: 12),
                ),
                isThreeLine: true,
                trailing: const Icon(Icons.info_outline, color: Colors.white54),
              ),
            ),
          const SizedBox(height: 8),
          const Text(
            'سبب عدم توفر الأرقام حاليًا: لم يتم ربط مصدر تحليلات BARQ موثوق بعد. لن تُستخدم بيانات تجريبية أو أرقام مصطنعة.',
            style: TextStyle(color: Colors.white60, fontSize: 12, height: 1.5),
          ),
        ],
      );

  Future<void> _loadCampaignDrafts() async {
    final requestVersion = ++_campaignDraftsRequestVersion;
    if (_token.isEmpty) {
      if (!mounted) return;
      setState(() {
        _campaignDrafts = [];
        _campaignDraftsLoading = false;
        _campaignDraftsError = 'سجّل الدخول بحساب المالك لعرض مسودات التسويق';
      });
      return;
    }
    setState(() {
      _campaignDraftsLoading = true;
      _campaignDraftsError = '';
    });
    try {
      final data = await _getJson('/v1/launch/campaign-drafts');
      if (!mounted || requestVersion != _campaignDraftsRequestVersion) return;
      final rawDrafts = data['drafts'] as List? ?? const [];
      setState(() {
        _campaignDrafts = rawDrafts
            .whereType<Map>()
            .map((item) => CampaignDraft.fromJson(
                  Map<String, dynamic>.from(item),
                ))
            .toList(growable: false);
      });
    } catch (error) {
      if (!mounted || requestVersion != _campaignDraftsRequestVersion) return;
      setState(() => _campaignDraftsError =
          error.toString().replaceFirst('Exception: ', ''));
    } finally {
      if (mounted && requestVersion == _campaignDraftsRequestVersion) {
        setState(() => _campaignDraftsLoading = false);
      }
    }
  }

  Future<void> _createCampaignDraft() async {
    if (_token.isEmpty) return;
    final titleController = TextEditingController();
    final contentController = TextEditingController();
    var language = 'ar';
    var channel = 'social';
    final draftInput = await showDialog<Map<String, String>>(
      context: context,
      builder: (dialogContext) => StatefulBuilder(
        builder: (dialogContext, setDialogState) => AlertDialog(
          title: const Text('مسودة تسويقية جديدة'),
          content: SingleChildScrollView(
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                TextField(
                  controller: titleController,
                  maxLength: 160,
                  decoration: const InputDecoration(labelText: 'عنوان المسودة'),
                ),
                const SizedBox(height: 8),
                DropdownButtonFormField<String>(
                  initialValue: language,
                  decoration: const InputDecoration(labelText: 'اللغة'),
                  items: const [
                    DropdownMenuItem(value: 'ar', child: Text('العربية')),
                    DropdownMenuItem(value: 'en', child: Text('English')),
                  ],
                  onChanged: (value) {
                    if (value != null) setDialogState(() => language = value);
                  },
                ),
                const SizedBox(height: 8),
                DropdownButtonFormField<String>(
                  initialValue: channel,
                  decoration:
                      const InputDecoration(labelText: 'القناة المقترحة'),
                  items: const [
                    DropdownMenuItem(
                        value: 'social', child: Text('منصات التواصل')),
                    DropdownMenuItem(
                        value: 'store_listing', child: Text('وصف المتجر')),
                    DropdownMenuItem(
                        value: 'community', child: Text('المجتمع')),
                    DropdownMenuItem(
                        value: 'press', child: Text('بيان إعلامي')),
                    DropdownMenuItem(
                        value: 'in_app', child: Text('داخل التطبيق')),
                    DropdownMenuItem(value: 'other', child: Text('أخرى')),
                  ],
                  onChanged: (value) {
                    if (value != null) setDialogState(() => channel = value);
                  },
                ),
                const SizedBox(height: 8),
                TextField(
                  controller: contentController,
                  maxLength: 12000,
                  maxLines: 6,
                  decoration: const InputDecoration(
                    labelText: 'محتوى المسودة',
                    alignLabelWithHint: true,
                  ),
                ),
              ],
            ),
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.pop(dialogContext),
              child: const Text('إلغاء'),
            ),
            FilledButton(
              onPressed: () {
                if (titleController.text.trim().isEmpty ||
                    contentController.text.trim().isEmpty) {
                  ScaffoldMessenger.of(dialogContext).showSnackBar(
                    const SnackBar(
                        content: Text('أدخل العنوان والمحتوى أولًا')),
                  );
                  return;
                }
                Navigator.pop(dialogContext, {
                  'title': titleController.text.trim(),
                  'content': contentController.text.trim(),
                  'language': language,
                  'channel': channel,
                });
              },
              child: const Text('حفظ كمسودة'),
            ),
          ],
        ),
      ),
    );
    titleController.dispose();
    contentController.dispose();
    if (draftInput == null) return;
    try {
      final response = await http
          .post(
            Uri.parse(_base + '/v1/launch/campaign-drafts'),
            headers: _headers,
            body: jsonEncode(draftInput),
          )
          .timeout(const Duration(seconds: 18));
      if (response.statusCode != 201) {
        throw Exception('تعذر حفظ المسودة؛ تحقق من تطبيق تحديث قاعدة البيانات');
      }
      final data = Map<String, dynamic>.from(jsonDecode(response.body) as Map);
      final draft = CampaignDraft.fromJson(
        Map<String, dynamic>.from(data['draft'] as Map),
      );
      if (!mounted) return;
      setState(() => _campaignDrafts = [draft, ..._campaignDrafts]);
    } catch (error) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
              content: Text(error.toString().replaceFirst('Exception: ', ''))),
        );
      }
    }
  }

  Widget _campaignDraftsView() => ListView(
        padding: const EdgeInsets.fromLTRB(16, 12, 16, 100),
        children: [
          Row(
            children: [
              IconButton(
                tooltip: 'العودة للرئيسية',
                onPressed: () => setState(() => _tab = 0),
                icon: const Icon(Icons.arrow_forward),
              ),
              const Expanded(
                child: Text(
                  'مسودات التسويق',
                  style: TextStyle(fontSize: 22, fontWeight: FontWeight.w800),
                ),
              ),
              IconButton(
                tooltip: 'تحديث المسودات',
                onPressed: _campaignDraftsLoading ? null : _loadCampaignDrafts,
                icon: const Icon(Icons.refresh),
              ),
            ],
          ),
          const Text(
            'مساحة خاصة لإعداد محتوى BARQ بالعربية والإنجليزية. كل العناصر مسودات فقط ولا يوجد نشر أو إرسال خارجي.',
            style: TextStyle(color: Colors.white70, height: 1.5),
          ),
          if (_campaignDraftsLoading) ...[
            const SizedBox(height: 12),
            const LinearProgressIndicator(),
          ],
          if (_campaignDraftsError.isNotEmpty) ...[
            const SizedBox(height: 10),
            _emptyState('تعذر تحميل المسودات', _campaignDraftsError),
            if (_token.isNotEmpty)
              TextButton(
                onPressed: _loadCampaignDrafts,
                child: const Text('إعادة المحاولة'),
              ),
          ],
          if (_token.isEmpty) ...[
            const SizedBox(height: 8),
            const Text(
              'سجّل الدخول بحساب المالك لعرض المسودات المحفوظة ومزامنتها.',
              style: TextStyle(color: Colors.white60, fontSize: 12),
            ),
          ],
          if (_token.isNotEmpty)
            Padding(
              padding: const EdgeInsets.symmetric(vertical: 12),
              child: FilledButton.icon(
                onPressed: _createCampaignDraft,
                icon: const Icon(Icons.add),
                label: const Text('إنشاء مسودة'),
              ),
            ),
          if (_token.isNotEmpty &&
              !_campaignDraftsLoading &&
              _campaignDrafts.isEmpty &&
              _campaignDraftsError.isEmpty)
            _emptyState(
                'لا توجد مسودات', 'أنشئ أول مسودة تسويقية واحفظها للمراجعة.'),
          ..._campaignDrafts.map((draft) => Card(
                child: Padding(
                  padding: const EdgeInsets.all(14),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Row(
                        children: [
                          Expanded(
                            child: Text(draft.title,
                                style: const TextStyle(
                                    fontWeight: FontWeight.bold)),
                          ),
                          const Text('مسودة',
                              style: TextStyle(color: _gold, fontSize: 11)),
                        ],
                      ),
                      const SizedBox(height: 6),
                      Text(
                        (draft.language == 'ar' ? 'العربية' : 'English') +
                            ' • ' +
                            draft.channel,
                        style: const TextStyle(
                            color: Colors.white54, fontSize: 11),
                      ),
                      const SizedBox(height: 10),
                      SelectableText(draft.content),
                    ],
                  ),
                ),
              )),
          const SizedBox(height: 12),
          const Text(
            'لا تتوفر في هذه المرحلة أزرار نشر أو إرسال أو حملات مدفوعة. يلزم اعتماد مستقل للمحتوى والجمهور والقناة قبل أي تواصل خارجي.',
            style: TextStyle(color: Colors.white60, fontSize: 12, height: 1.5),
          ),
        ],
      );

  Widget _launchReadinessView() {
    final items = _launchReadinessItems;
    final verified = items
        .where((item) => item.status == LaunchReadinessStatus.verified)
        .length;
    final blocked = items
        .where((item) => item.status == LaunchReadinessStatus.blocked)
        .length;
    Color statusColor(LaunchReadinessStatus status) {
      switch (status) {
        case LaunchReadinessStatus.verified:
          return const Color(0xFF55C99A);
        case LaunchReadinessStatus.blocked:
          return const Color(0xFFFF9B72);
        case LaunchReadinessStatus.ownerApprovalRequired:
          return _gold;
        case LaunchReadinessStatus.inProgress:
          return _blue;
        case LaunchReadinessStatus.notStarted:
          return Colors.white54;
      }
    }

    return ListView(
      padding: const EdgeInsets.fromLTRB(16, 12, 16, 100),
      children: [
        Row(
          children: [
            IconButton(
              tooltip: 'العودة للرئيسية',
              onPressed: () => setState(() => _tab = 0),
              icon: const Icon(Icons.arrow_forward),
            ),
            const Expanded(
              child: Text(
                'جاهزية الإطلاق',
                style: TextStyle(fontSize: 22, fontWeight: FontWeight.w800),
              ),
            ),
            IconButton(
              tooltip: 'تحديث القائمة',
              onPressed: _launchReadinessLoading ? null : _loadLaunchReadiness,
              icon: const Icon(Icons.refresh),
            ),
          ],
        ),
        const SizedBox(height: 6),
        const Text(
          'قائمة متابعة داخل BARQ Admin. الحالات تعكس الأدلة المسجلة فقط؛ لا تعني أن التطبيق جاهز للنشر.',
          style: TextStyle(color: Colors.white70, height: 1.5),
        ),
        if (_launchReadinessLoading) ...[
          const SizedBox(height: 12),
          const LinearProgressIndicator(),
        ],
        if (_launchReadinessError.isNotEmpty) ...[
          const SizedBox(height: 10),
          _emptyState('تعذر مزامنة لوحة الإطلاق', _launchReadinessError),
          if (_token.isNotEmpty)
            TextButton(
              onPressed: _loadLaunchReadiness,
              child: const Text('إعادة المحاولة'),
            ),
        ],
        if (_token.isEmpty) ...[
          const SizedBox(height: 8),
          const Text(
            'المعروض نسخة مرجعية للقراءة فقط. سجّل الدخول لمزامنة القائمة وحفظ تقدمها بين الأجهزة.',
            style: TextStyle(color: Colors.white60, fontSize: 12),
          ),
        ],
        if (_token.isNotEmpty && !_launchReadinessLoading && items.isEmpty) ...[
          const SizedBox(height: 14),
          _emptyState(
            'لم تُهيأ لوحة الإطلاق بعد',
            'أنشئ البنود الافتراضية مرة واحدة لحفظها ضمن مساحة عمل المالك.',
          ),
          FilledButton.icon(
            onPressed: _initializeLaunchReadiness,
            icon: const Icon(Icons.playlist_add_check),
            label: const Text('تهيئة لوحة الإطلاق'),
          ),
        ],
        if (items.isNotEmpty) ...[
          const SizedBox(height: 14),
          Row(
            children: [
              Expanded(
                child: _metricCard(
                  'تم التحقق',
                  verified.toString() + ' / ' + items.length.toString(),
                  Icons.verified_outlined,
                  const Color(0xFF55C99A),
                ),
              ),
              const SizedBox(width: 10),
              Expanded(
                child: _metricCard(
                  'عوائق مفتوحة',
                  blocked.toString(),
                  Icons.warning_amber_outlined,
                  _gold,
                ),
              ),
            ],
          ),
          const SizedBox(height: 12),
          ...items.map((item) => Card(
                child: Padding(
                  padding: const EdgeInsets.all(14),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Row(
                        children: [
                          Expanded(
                            child: Text(
                              item.title,
                              style:
                                  const TextStyle(fontWeight: FontWeight.bold),
                            ),
                          ),
                          const SizedBox(width: 8),
                          Container(
                            padding: const EdgeInsets.symmetric(
                              horizontal: 9,
                              vertical: 5,
                            ),
                            decoration: BoxDecoration(
                              color: statusColor(item.status)
                                  .withValues(alpha: .14),
                              borderRadius: BorderRadius.circular(20),
                            ),
                            child: Text(
                              item.status.label,
                              style: TextStyle(
                                color: statusColor(item.status),
                                fontSize: 11,
                                fontWeight: FontWeight.w700,
                              ),
                            ),
                          ),
                        ],
                      ),
                      const SizedBox(height: 8),
                      Text(item.description,
                          style: const TextStyle(color: Colors.white70)),
                      if (item.evidence.isNotEmpty) ...[
                        const SizedBox(height: 8),
                        Text(
                          'الدليل / العائق: ' + item.evidence,
                          style: const TextStyle(
                            color: Colors.white60,
                            fontSize: 12,
                            height: 1.4,
                          ),
                        ),
                      ],
                      if (_token.isNotEmpty &&
                          item.id != 'release_approval') ...[
                        const SizedBox(height: 8),
                        Align(
                          alignment: Alignment.centerLeft,
                          child: TextButton.icon(
                            onPressed: _launchReadinessLoading
                                ? null
                                : () => _editLaunchReadiness(item),
                            icon: const Icon(Icons.edit_outlined, size: 16),
                            label: const Text('تحديث البند'),
                          ),
                        ),
                      ],
                      if (item.id == 'release_approval')
                        const Padding(
                          padding: EdgeInsets.only(top: 8),
                          child: Text(
                            'هذا البند محمي: لا يمكن اعتماده من لوحة المتابعة.',
                            style:
                                TextStyle(color: Colors.white60, fontSize: 11),
                          ),
                        ),
                    ],
                  ),
                ),
              )),
        ],
        const SizedBox(height: 12),
        const Text(
          'حدود الإصدار: لا يتم إنشاء APK أو دمج PR أو النشر أو إطلاق حملة عامة من هذه الشاشة. كل إجراء يحتاج موافقة مستقلة ومحددة من المالك.',
          style: TextStyle(color: Colors.white60, fontSize: 12, height: 1.5),
        ),
      ],
    );
  }

  Widget _dashboard() {
    final pending = _approvals.where((item) => item.status == 'pending').length;
    final active = _tasks
        .where(
          (task) => [
            'queued',
            'running',
            'paused',
            'needs_approval',
          ].contains(task.status),
        )
        .length;
    return ListView(
      padding: const EdgeInsets.fromLTRB(16, 12, 16, 100),
      children: [
        if (!_online && _cacheSavedAt != null)
          Card(
            child: ListTile(
              leading:
                  const Icon(Icons.cloud_off_outlined, color: Colors.orange),
              title: const Text('تعرض نسخة محفوظة — البيانات قديمة'),
              subtitle: Text(
                  'آخر مزامنة ناجحة: ${_cacheSavedAt!} بالتوقيت العالمي. ستُحدّث البيانات عند عودة الاتصال.'),
            ),
          ),
        if (_token.isEmpty) _signInCard(),
        _workspaceCard(),
        const SizedBox(height: 8),
        Card(
          child: ListTile(
            leading: const CircleAvatar(
              backgroundColor: Color(0x33E8B95B),
              child: Icon(Icons.campaign_outlined, color: _gold),
            ),
            title: const Text('مسودات التسويق',
                style: TextStyle(fontWeight: FontWeight.bold)),
            subtitle: const Text('كتابة محتوى عربي وإنجليزي دون نشر تلقائي'),
            trailing: const Icon(Icons.chevron_left),
            onTap: () {
              setState(() => _tab = 8);
              _loadCampaignDrafts();
            },
          ),
        ),
        const SizedBox(height: 12),
        Card(
          child: ListTile(
            leading: const CircleAvatar(
              backgroundColor: Color(0x332785FF),
              child: Icon(Icons.query_stats, color: _blue),
            ),
            title: const Text('مؤشرات النمو',
                style: TextStyle(fontWeight: FontWeight.bold)),
            subtitle: const Text('مصادر البيانات والقيم الموثوقة دون تقديرات'),
            trailing: const Icon(Icons.chevron_left),
            onTap: () {
              setState(() => _tab = 9);
              _loadGrowthMetrics();
            },
          ),
        ),
        Card(
          child: ListTile(
            leading: const CircleAvatar(
              backgroundColor: Color(0x332785FF),
              child: Icon(Icons.rocket_launch_outlined, color: _blue),
            ),
            title: const Text('جاهزية الإطلاق',
                style: TextStyle(fontWeight: FontWeight.bold)),
            subtitle: const Text('قائمة تحقق وأدلة الإطلاق والنمو'),
            trailing: const Icon(Icons.chevron_left),
            onTap: () {
              setState(() => _tab = 7);
              _loadLaunchReadiness();
            },
          ),
        ),
        Card(
          child: ListTile(
            leading: const CircleAvatar(
              backgroundColor: Color(0x332785FF),
              child: Icon(Icons.psychology_alt_outlined, color: _blue),
            ),
            title: const Text('تشخيص BARQ Brain',
                style: TextStyle(fontWeight: FontWeight.bold)),
            subtitle:
                const Text('تحليل الحوادث بأدلة موثوقة وخطة إصلاح معزولة'),
            trailing: const Icon(Icons.chevron_left),
            onTap: () {
              setState(() => _tab = 10);
              _loadBrainDiagnoses();
            },
          ),
        ),
        Card(
          child: ListTile(
            leading: const CircleAvatar(
              backgroundColor: Color(0x332785FF),
              child: Icon(Icons.schedule_outlined, color: _blue),
            ),
            title: const Text('جدولة المراقبة والمزامنة',
                style: TextStyle(fontWeight: FontWeight.bold)),
            subtitle: const Text(
                'فحوص سحابية اختيارية ونسخ محفوظة عند انقطاع الاتصال'),
            trailing: const Icon(Icons.chevron_left),
            onTap: () {
              setState(() => _tab = 11);
              _loadPlatformSchedule();
            },
          ),
        ),
        if (_token.isNotEmpty) _activationCodeCard(),
        const SizedBox(height: 14),
        Row(
          children: [
            Expanded(
              child: _metricCard(
                'المهام النشطة',
                active.toString(),
                Icons.bolt,
                _blue,
              ),
            ),
            const SizedBox(width: 10),
            Expanded(
              child: _metricCard(
                'بانتظار موافقتك',
                pending.toString(),
                Icons.shield_outlined,
                _gold,
              ),
            ),
          ],
        ),
        const SizedBox(height: 18),
        const Text(
          'BARQ Brain',
          style: TextStyle(fontSize: 18, fontWeight: FontWeight.bold),
        ),
        const SizedBox(height: 8),
        Card(
          child: Padding(
            padding: const EdgeInsets.all(18),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                const Row(
                  children: [
                    CircleAvatar(
                      backgroundColor: Color(0x332785FF),
                      child: Icon(Icons.auto_awesome, color: _blue),
                    ),
                    SizedBox(width: 10),
                    Expanded(
                      child: Text(
                        'المساعد والحارس — BARQ Brain',
                        style: TextStyle(fontWeight: FontWeight.bold),
                      ),
                    ),
                    Icon(Icons.cloud_done_outlined, color: _gold),
                  ],
                ),
                const SizedBox(height: 12),
                const Text(
                  'أرسل له مهمة لبناء برق معك، أو اطلب تحليلًا وخطة. يجري ربط معرفته بمصادر المشروع وإصداراتها؛ لا يدّعي معرفة ملف لم تتم فهرسته أو التحقق منه. التنفيذ المستمر يحتاج تهيئة خادم Preview.',
                ),
                const SizedBox(height: 10),
                Container(
                  padding: const EdgeInsets.all(12),
                  decoration: BoxDecoration(
                    color: const Color(0x1A2785FF),
                    borderRadius: BorderRadius.circular(12),
                    border: Border.all(color: _blue.withValues(alpha: .25)),
                  ),
                  child: const Text(
                    'نطاق العمل الحالي: المرحلة السادسة لإدارة منصة برق، وتشمل صفحة المستخدمين والمجموعات، مع جميع اختبارات ومعايير المعرفة المتبقية من المرحلة الخامسة. BARQ Brain هو المساعد والحارس نفسه، بهوية واحدة؛ يعمل على فهم المشروعين وفهرسة المتطلبات والقرارات والبنية والكود والواجهات والاختبارات، ويُظهر المصادر وما لم تتم تغطيته بعد. BARQ هو المنتج، وSPARK ميزة القصص فقط، وBARQ Admin تطبيق الإدارة المستقل. لا دمج أو نشر أو تغيير إنتاج أو إجراء تدميري دون موافقة محددة. يعتمد دخول المالك على Google OIDC مع PKCE والتحقق من الهوية والجلسة على الخادم.',
                    style: TextStyle(
                      fontSize: 12,
                      height: 1.5,
                      color: Colors.white70,
                    ),
                  ),
                ),
                const SizedBox(height: 12),
                FilledButton.icon(
                  onPressed: _showBrainChat,
                  icon: const Icon(Icons.chat_bubble_outline),
                  label: const Text('تحدث مع BARQ Brain'),
                ),
                const SizedBox(height: 8),
                OutlinedButton.icon(
                  onPressed: () => _showCreateTask(assistant: true),
                  icon: const Icon(Icons.add),
                  label: const Text('إرسال مهمة للمساعد'),
                ),
                const SizedBox(height: 8),
                OutlinedButton.icon(
                  onPressed: _showVisionAnalysis,
                  icon: const Icon(Icons.image_search_outlined),
                  label: const Text('أرسل صورة لتحليلها'),
                ),
                const SizedBox(height: 8),
                OutlinedButton.icon(
                  onPressed: _showImageGeneration,
                  icon: const Icon(Icons.auto_awesome),
                  label: const Text('اطلب من المساعد إنشاء صورة'),
                ),
              ],
            ),
          ),
        ),
        const SizedBox(height: 18),
        Row(
          mainAxisAlignment: MainAxisAlignment.spaceBetween,
          children: [
            const Text(
              'آخر المهام',
              style: TextStyle(fontSize: 17, fontWeight: FontWeight.bold),
            ),
            TextButton(
              onPressed: () => setState(() => _tab = 1),
              child: const Text('عرض الكل'),
            ),
          ],
        ),
        if (_tasks.isEmpty)
          _emptyState('لا توجد مهام بعد', 'ابدأ بإرسال أول مهمة إلى BARQ Brain')
        else
          ..._tasks.take(3).map(_taskTile),
      ],
    );
  }

  Widget _signInCard() => Card(
        child: Padding(
          padding: const EdgeInsets.all(18),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              const Icon(Icons.verified_user_outlined, color: _gold, size: 34),
              const SizedBox(height: 10),
              const Text(
                'تسجيل دخول مالك BARQ Admin',
                textAlign: TextAlign.center,
                style: TextStyle(fontSize: 17, fontWeight: FontWeight.bold),
              ),
              const SizedBox(height: 7),
              const Text(
                'استخدم حساب Google المعتمد للمالك. سيُفتح تسجيل الدخول الآمن عبر المتصفح مع PKCE.',
                textAlign: TextAlign.center,
                style: TextStyle(color: Colors.white70, height: 1.4),
              ),
              const SizedBox(height: 14),
              FilledButton.icon(
                onPressed: _apiBase.isEmpty ? _showSettings : _loginWithGoogle,
                icon: const Icon(Icons.login),
                label: Text(
                  _apiBase.isEmpty
                      ? 'إعداد عنوان الخادم'
                      : 'المتابعة باستخدام Google',
                ),
              ),
              TextButton.icon(
                  onPressed:
                      _apiBase.isEmpty ? _showSettings : _showActivationEntry,
                  icon: const Icon(Icons.key_outlined),
                  label: const Text('تفعيل برمز من الهاتف الأساسي')),
            ],
          ),
        ),
      );

  Future<void> _showDevices() async {
    try {
      final data = await _getJson('/v1/devices');
      final devices = (data['devices'] as List? ?? [])
          .whereType<Map>()
          .map((item) => Map<String, dynamic>.from(item))
          .toList();
      if (!mounted) return;
      await showDialog<void>(
        context: context,
        builder: (dialogContext) => AlertDialog(
          title: const Text('أجهزة المالك والجلسات'),
          content: SizedBox(
            width: double.maxFinite,
            child: devices.isEmpty
                ? const Text('لا توجد أجهزة مسجلة')
                : ListView(
                    shrinkWrap: true,
                    children: devices
                        .map(
                          (device) => ListTile(
                            contentPadding: EdgeInsets.zero,
                            leading: const Icon(Icons.phone_android),
                            title: Text(
                              (device['device_name'] ?? 'جهاز').toString(),
                            ),
                            subtitle: Text(
                              (device['platform'] ?? '').toString() +
                                  ' • آخر نشاط: ' +
                                  (device['last_seen_at'] ?? '-').toString() +
                                  ((device['revoked_at'] == null)
                                      ? ''
                                      : ' • ملغى'),
                            ),
                            trailing: device['revoked_at'] == null
                                ? IconButton(
                                    tooltip: 'إبطال هذا الجهاز',
                                    icon: const Icon(
                                      Icons.block,
                                      color: Colors.redAccent,
                                    ),
                                    onPressed: () async {
                                      final id =
                                          (device['id'] ?? '').toString();
                                      final response = await http
                                          .delete(
                                            Uri.parse(
                                              _base + '/v1/devices/' + id,
                                            ),
                                            headers: _headers,
                                          )
                                          .timeout(const Duration(seconds: 15));
                                      if (response.statusCode == 200 &&
                                          dialogContext.mounted) {
                                        Navigator.pop(dialogContext);
                                        await _load();
                                      }
                                    },
                                  )
                                : const Icon(
                                    Icons.check_circle_outline,
                                    color: Colors.white38,
                                  ),
                          ),
                        )
                        .toList(),
                  ),
          ),
          actions: [
            TextButton(
              onPressed: () async {
                final response = await http
                    .post(
                      Uri.parse(_base + '/v1/devices/revoke-all'),
                      headers: _headers,
                    )
                    .timeout(const Duration(seconds: 15));
                if (dialogContext.mounted) Navigator.pop(dialogContext);
                if (response.statusCode == 200) await _logout();
              },
              child: const Text('إبطال جميع الأجهزة'),
            ),
            TextButton(
              onPressed: () => Navigator.pop(dialogContext),
              child: const Text('إغلاق'),
            ),
          ],
        ),
      );
    } catch (error) {
      if (mounted)
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text('تعذر تحميل الأجهزة: ' + error.toString())),
        );
    }
  }

  Widget _workspaceCard() {
    final project = (_workspace['current_project'] ?? 'BARQ').toString();
    final phase =
        (_workspace['current_phase'] ?? 'لم تُحدد المرحلة').toString();
    return Container(
      padding: const EdgeInsets.all(20),
      decoration: BoxDecoration(
        borderRadius: BorderRadius.circular(24),
        gradient: const LinearGradient(
          begin: Alignment.topRight,
          end: Alignment.bottomLeft,
          colors: [Color(0xFF174C91), Color(0xFF15243E), Color(0xFF151E31)],
        ),
        border: Border.all(color: Colors.white.withValues(alpha: .08)),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              const Icon(Icons.bolt, color: _gold, size: 28),
              const SizedBox(width: 8),
              const Text(
                'مساحة عمل المالك',
                style: TextStyle(fontWeight: FontWeight.w700),
              ),
              const Spacer(),
              Icon(
                _online ? Icons.cloud_done : Icons.cloud_off,
                color: _online ? const Color(0xFF6DD6A4) : Colors.white60,
              ),
            ],
          ),
          const SizedBox(height: 20),
          Text(
            project,
            style: const TextStyle(fontSize: 28, fontWeight: FontWeight.w800),
          ),
          const SizedBox(height: 4),
          Text(
            'آخر موضع محفوظ: ' + phase,
            style: const TextStyle(color: Colors.white70),
          ),
          const SizedBox(height: 14),
          const Text(
            'حالة المزامنة',
            style: TextStyle(color: Colors.white60, fontSize: 12),
          ),
          const SizedBox(height: 3),
          Text(
            _online
                ? 'متصل — الخادم هو المرجع الأساسي'
                : 'عرض آخر نسخة محفوظة على هذا الهاتف',
            style: const TextStyle(fontWeight: FontWeight.w600),
          ),
        ],
      ),
    );
  }

  Widget _metricCard(String label, String value, IconData icon, Color color) =>
      Card(
        child: Padding(
          padding: const EdgeInsets.all(16),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Icon(icon, color: color),
              const SizedBox(height: 12),
              Text(
                value,
                style: const TextStyle(
                  fontSize: 26,
                  fontWeight: FontWeight.w800,
                ),
              ),
              Text(
                label,
                style: const TextStyle(color: Colors.white70, fontSize: 12),
              ),
            ],
          ),
        ),
      );

  Widget _tasksView() => ListView(
        padding: const EdgeInsets.fromLTRB(16, 12, 16, 100),
        children: [
          const Text(
            'سجل المهام ونقاط التقدم',
            style: TextStyle(fontSize: 19, fontWeight: FontWeight.bold),
          ),
          const SizedBox(height: 6),
          const Text(
            'المهام التي وصلت إلى الخادم يمكن استعادتها من أي جهاز بعد تسجيل الدخول.',
            style: TextStyle(color: Colors.white60),
          ),
          const SizedBox(height: 14),
          if (_tasks.isEmpty)
            _emptyState(
              'قائمة المهام فارغة',
              'أضف مهمة جديدة أو أرسل طلبًا إلى BARQ Brain',
            )
          else
            ..._tasks.map(_taskTile),
        ],
      );

  Widget _taskTile(AdminTask task) {
    final local = task.status == 'draft_offline';
    final statusColor = local
        ? _gold
        : switch (task.status) {
            'completed' => const Color(0xFF6DD6A4),
            'failed' => const Color(0xFFFF8585),
            'needs_approval' => _gold,
            'running' => _blue,
            _ => Colors.white60,
          };
    return Card(
      margin: const EdgeInsets.only(bottom: 10),
      child: Padding(
        padding: const EdgeInsets.all(15),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                Expanded(
                  child: Text(
                    task.title,
                    style: const TextStyle(fontWeight: FontWeight.bold),
                  ),
                ),
                Container(
                  padding: const EdgeInsets.symmetric(
                    horizontal: 9,
                    vertical: 5,
                  ),
                  decoration: BoxDecoration(
                    color: statusColor.withValues(alpha: .14),
                    borderRadius: BorderRadius.circular(20),
                  ),
                  child: Text(
                    local ? 'محلي' : task.status,
                    style: TextStyle(color: statusColor, fontSize: 11),
                  ),
                ),
              ],
            ),
            if (task.description.isNotEmpty) ...[
              const SizedBox(height: 8),
              Text(
                task.description,
                maxLines: 2,
                overflow: TextOverflow.ellipsis,
                style: const TextStyle(color: Colors.white70, fontSize: 13),
              ),
            ],
            if (task.nextAction.isNotEmpty) ...[
              const SizedBox(height: 9),
              Text(
                'التالي: ' + task.nextAction,
                style: const TextStyle(color: _gold, fontSize: 12),
              ),
            ],
            if (!local && task.checkpointVersion > 0) ...[
              const SizedBox(height: 5),
              Text(
                'نقطة التقدم ' + task.checkpointVersion.toString(),
                style: const TextStyle(color: Colors.white54, fontSize: 11),
              ),
            ],
          ],
        ),
      ),
    );
  }

  Widget _approvalsView() => ListView(
        padding: const EdgeInsets.fromLTRB(16, 12, 16, 100),
        children: [
          const Text(
            'موافقات المالك',
            style: TextStyle(fontSize: 19, fontWeight: FontWeight.bold),
          ),
          const SizedBox(height: 6),
          const Text(
            'لا ينشر المساعد ولا ينفق ولا يغيّر الإنتاج دون قرار واضح منك.',
            style: TextStyle(color: Colors.white60),
          ),
          const SizedBox(height: 14),
          if (_approvals.isEmpty)
            _emptyState(
              'لا توجد طلبات موافقة',
              'ستظهر هنا الإجراءات الحساسة قبل تنفيذها',
            )
          else
            ..._approvals.map(
              (approval) => Card(
                margin: const EdgeInsets.only(bottom: 12),
                child: Padding(
                  padding: const EdgeInsets.all(16),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Row(
                        children: [
                          Expanded(
                            child: Text(
                              approval.actionType,
                              style:
                                  const TextStyle(fontWeight: FontWeight.bold),
                            ),
                          ),
                          Text(
                            approval.status,
                            style: TextStyle(
                              color: approval.status == 'pending'
                                  ? _gold
                                  : Colors.white60,
                            ),
                          ),
                        ],
                      ),
                      const SizedBox(height: 10),
                      Text((approval.preview['summary'] ?? '').toString()),
                      const SizedBox(height: 5),
                      Text(
                        'الهدف: ' +
                            (approval.preview['target'] ?? '').toString(),
                        style: const TextStyle(
                            color: Colors.white60, fontSize: 12),
                      ),
                      Text(
                        'البيئة: ' +
                            (approval.preview['environment'] ?? '').toString(),
                        style: const TextStyle(
                            color: Colors.white60, fontSize: 12),
                      ),
                      if (approval.status == 'pending') ...[
                        const SizedBox(height: 12),
                        Row(
                          children: [
                            Expanded(
                              child: OutlinedButton(
                                onPressed: () =>
                                    _decideApproval(approval.id, 'rejected'),
                                child: const Text('رفض'),
                              ),
                            ),
                            const SizedBox(width: 10),
                            Expanded(
                              child: FilledButton(
                                onPressed: () =>
                                    _decideApproval(approval.id, 'approved'),
                                child: const Text('موافقة'),
                              ),
                            ),
                          ],
                        ),
                      ],
                    ],
                  ),
                ),
              ),
            ),
        ],
      );

  Future<void> _loadBrainDiagnoses() async {
    final requestVersion = ++_brainDiagnosesRequestVersion;
    if (_token.isEmpty) {
      if (!mounted) return;
      setState(() {
        _brainDiagnoses = [];
        _brainEvidenceIncidents = [];
        _brainDiagnosesLoading = false;
        _brainDiagnosesError =
            'سجّل الدخول بحساب المالك لعرض تشخيصات BARQ Brain';
      });
      return;
    }
    setState(() {
      _brainDiagnosesLoading = true;
      _brainDiagnosesError = '';
    });
    try {
      final results = await Future.wait([
        _getJson('/v1/brain/diagnoses?page=1&pageSize=25'),
        _getJson('/v1/platform/alerts?page=1&pageSize=25'),
      ]);
      if (!mounted || requestVersion != _brainDiagnosesRequestVersion) return;
      setState(() {
        _brainDiagnoses = (results[0]['diagnoses'] as List? ?? [])
            .whereType<Map>()
            .map((item) => Map<String, dynamic>.from(item))
            .toList(growable: false);
        _brainEvidenceIncidents = (results[1]['incidents'] as List? ?? [])
            .whereType<Map>()
            .map((item) => Map<String, dynamic>.from(item))
            .where((item) => item['status'] != 'resolved')
            .toList(growable: false);
      });
    } catch (error) {
      if (!mounted || requestVersion != _brainDiagnosesRequestVersion) return;
      setState(() => _brainDiagnosesError =
          error.toString().replaceFirst('Exception: ', ''));
    } finally {
      if (mounted && requestVersion == _brainDiagnosesRequestVersion) {
        setState(() => _brainDiagnosesLoading = false);
      }
    }
  }

  Future<void> _startBrainDiagnosis(Map<String, dynamic> incident) async {
    if (_token.isEmpty) return;
    final questionController = TextEditingController(
      text:
          'حلّل سبب هذا الحادث، وحدد الأدلة المتاحة وخطة إصلاح آمنة داخل فرع معزول.',
    );
    var projectKey = 'BARQ';
    final input = await showDialog<Map<String, String>>(
      context: context,
      builder: (dialogContext) => StatefulBuilder(
        builder: (dialogContext, updateDialog) => AlertDialog(
          title: const Text('تشخيص حادثة بواسطة BARQ Brain'),
          content: SingleChildScrollView(
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                DropdownButtonFormField<String>(
                  initialValue: projectKey,
                  decoration: const InputDecoration(labelText: 'المشروع'),
                  items: const [
                    DropdownMenuItem(value: 'BARQ', child: Text('BARQ')),
                    DropdownMenuItem(
                        value: 'BARQ Admin', child: Text('BARQ Admin')),
                  ],
                  onChanged: (value) {
                    if (value != null) updateDialog(() => projectKey = value);
                  },
                ),
                const SizedBox(height: 12),
                TextField(
                  controller: questionController,
                  minLines: 3,
                  maxLines: 5,
                  maxLength: 2000,
                  decoration: const InputDecoration(
                    labelText: 'ما الذي تريد تحليله؟',
                    helperText:
                        'لا تضع أرقام هواتف أو رسائل خاصة أو كلمات مرور.',
                    alignLabelWithHint: true,
                  ),
                ),
              ],
            ),
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.pop(dialogContext),
              child: const Text('إلغاء'),
            ),
            FilledButton(
              onPressed: () => Navigator.pop(dialogContext, {
                'projectKey': projectKey,
                'question': questionController.text.trim(),
              }),
              child: const Text('ابدأ التحليل'),
            ),
          ],
        ),
      ),
    );
    final question = input?['question'] ?? '';
    questionController.dispose();
    if (!mounted || input == null || question.isEmpty) return;

    setState(() {
      _brainDiagnosesLoading = true;
      _brainDiagnosesError = '';
    });
    try {
      Future<http.Response> submit() => http
          .post(
            Uri.parse(_base + '/v1/brain/diagnose'),
            headers: _headers,
            body: jsonEncode({
              'projectKey': input['projectKey'],
              'question': question,
              'evidence': [
                {'type': 'incident', 'id': incident['id'].toString()},
              ],
            }),
          )
          .timeout(const Duration(seconds: 60));
      var response = await submit();
      if (response.statusCode == 401 && await _refreshSession()) {
        response = await submit();
      }
      if (response.statusCode != 201) {
        throw Exception(
            'تعذر إنشاء التشخيص (' + response.statusCode.toString() + ')');
      }
      await _loadBrainDiagnoses();
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(
            content:
                Text('اكتمل التحليل وحُفظ التشخيص وخطة الإصلاح المقترحة.')),
      );
    } catch (error) {
      if (!mounted) return;
      setState(() => _brainDiagnosesError =
          error.toString().replaceFirst('Exception: ', ''));
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text(_brainDiagnosesError)),
      );
    } finally {
      if (mounted) setState(() => _brainDiagnosesLoading = false);
    }
  }

  Widget _brainDiagnosisView() => ListView(
        padding: const EdgeInsets.fromLTRB(16, 12, 16, 100),
        children: [
          const Text(
            'تشخيص BARQ Brain',
            style: TextStyle(fontSize: 21, fontWeight: FontWeight.w800),
          ),
          const SizedBox(height: 6),
          const Text(
            'يربط التحليل بالحوادث والأدلة التشغيلية فقط. لا يقرأ الرسائل أو الوسائط أو أرقام الهواتف، ولا ينفذ إصلاحًا على الإنتاج.',
            style: TextStyle(color: Colors.white60, fontSize: 12, height: 1.5),
          ),
          Row(
            children: [
              const Expanded(child: Text('التشخيصات وخطط الإصلاح')),
              IconButton(
                tooltip: 'تحديث التشخيصات',
                onPressed: _brainDiagnosesLoading ? null : _loadBrainDiagnoses,
                icon: const Icon(Icons.refresh),
              ),
            ],
          ),
          if (_brainDiagnosesLoading) const LinearProgressIndicator(),
          if (_brainDiagnosesError.isNotEmpty)
            _emptyState('تعذر تحميل تشخيصات BARQ Brain', _brainDiagnosesError),
          if (_token.isEmpty)
            _emptyState(
                'يلزم تسجيل الدخول', 'سجّل الدخول بحساب المالك لعرض التشخيصات'),
          if (_token.isNotEmpty) ...[
            const SizedBox(height: 8),
            const Text('الحوادث المتاحة للتحليل',
                style: TextStyle(fontWeight: FontWeight.bold, fontSize: 16)),
            if (_brainEvidenceIncidents.isEmpty && !_brainDiagnosesLoading)
              _emptyState('لا توجد حوادث مفتوحة',
                  'تظهر الحوادث هنا عند تسجيل دليل تشغيلي موثوق'),
            ..._brainEvidenceIncidents.map((incident) => Card(
                  margin: const EdgeInsets.only(bottom: 8),
                  child: Padding(
                    padding: const EdgeInsets.all(12),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Row(children: [
                          Expanded(
                            child: Text(
                              (incident['reason_code'] ?? 'حادث تشغيلي')
                                  .toString(),
                              style:
                                  const TextStyle(fontWeight: FontWeight.bold),
                            ),
                          ),
                          Text(
                            (incident['severity'] ?? 'unknown').toString(),
                            style: const TextStyle(color: _gold, fontSize: 12),
                          ),
                        ]),
                        const SizedBox(height: 5),
                        Text(
                          'المصدر: ${incident['source_id'] ?? '—'} • التكرار: ${incident['recurrence_count'] ?? 1}',
                          style: const TextStyle(
                              color: Colors.white60, fontSize: 11),
                        ),
                        Align(
                          alignment: AlignmentDirectional.centerEnd,
                          child: TextButton.icon(
                            onPressed: _brainDiagnosesLoading
                                ? null
                                : () => _startBrainDiagnosis(incident),
                            icon: const Icon(Icons.psychology_alt_outlined),
                            label: const Text('حلّل بالأدلة'),
                          ),
                        ),
                      ],
                    ),
                  ),
                )),
            const SizedBox(height: 12),
            const Text('التشخيصات المحفوظة',
                style: TextStyle(fontWeight: FontWeight.bold, fontSize: 16)),
            if (_brainDiagnoses.isEmpty && !_brainDiagnosesLoading)
              _emptyState('لا توجد تشخيصات بعد',
                  'اختر حادثة لبدء تحليلها بواسطة BARQ Brain'),
            ..._brainDiagnoses.map((diagnosis) => Card(
                  margin: const EdgeInsets.only(bottom: 10),
                  child: Padding(
                    padding: const EdgeInsets.all(14),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Row(children: [
                          Expanded(
                            child: Text(
                              (diagnosis['project_key'] ?? '').toString(),
                              style:
                                  const TextStyle(fontWeight: FontWeight.bold),
                            ),
                          ),
                          Text(
                            'الثقة: ${diagnosis['confidence'] ?? 'غير محددة'}',
                            style: const TextStyle(color: _gold, fontSize: 11),
                          ),
                        ]),
                        const SizedBox(height: 7),
                        Text((diagnosis['summary'] ?? '').toString()),
                        const SizedBox(height: 8),
                        Text(
                          'خطة الإصلاح: ${diagnosis['repair_summary'] ?? 'غير متاحة'}',
                          style: const TextStyle(
                              color: Colors.white70, fontSize: 12),
                        ),
                        Text(
                          'المخاطر: ${diagnosis['risk_level'] ?? 'غير محددة'} • الحالة: ${diagnosis['repair_status'] ?? diagnosis['status'] ?? '—'}',
                          style: const TextStyle(
                              color: Colors.white54, fontSize: 11),
                        ),
                        if ((diagnosis['branch_name'] ?? '')
                            .toString()
                            .isNotEmpty)
                          Text(
                            'الفرع المعزول: ${diagnosis['branch_name']}',
                            style: const TextStyle(
                                color: Colors.white54, fontSize: 11),
                          ),
                        if ((diagnosis['head_commit_short'] ?? '')
                            .toString()
                            .isNotEmpty)
                          Text(
                            'نسخة الاختبار: ${diagnosis['head_commit_short']}',
                            style: const TextStyle(
                                color: Colors.white54, fontSize: 11),
                          ),
                      ],
                    ),
                  ),
                )),
          ],
        ],
      );

  Future<void> _loadAudit({int page = 1}) async {
    if (_token.isEmpty) return;
    setState(() {
      _auditLoading = true;
      _auditError = '';
    });
    try {
      final query =
          Uri.encodeQueryComponent(_auditSearchController.text.trim());
      final data = await _getJson(
          '/v1/audit?q=' + query + '&page=' + page.toString() + '&pageSize=25');
      if (!mounted) return;
      setState(() {
        _auditEvents = (data['events'] as List? ?? [])
            .whereType<Map>()
            .map((item) => Map<String, dynamic>.from(item))
            .toList();
        _auditPage = (data['page'] as num?)?.toInt() ?? page;
        _auditTotalPages = (data['totalPages'] as num?)?.toInt() ?? 1;
        _auditTotal = (data['total'] as num?)?.toInt() ?? _auditEvents.length;
      });
    } catch (error) {
      if (!mounted) return;
      setState(
          () => _auditError = error.toString().replaceFirst('Exception: ', ''));
    } finally {
      if (mounted) setState(() => _auditLoading = false);
    }
  }

  Widget _auditView() => ListView(
        padding: const EdgeInsets.fromLTRB(16, 12, 16, 100),
        children: [
          const Text(
            'سجل النشاط والتدقيق',
            style: TextStyle(fontSize: 19, fontWeight: FontWeight.bold),
          ),
          const SizedBox(height: 6),
          const Text(
            'سجل للقراءة فقط للأحداث المسجلة على مساحة إدارة BARQ.',
            style: TextStyle(color: Colors.white60),
          ),
          const SizedBox(height: 14),
          TextField(
            controller: _auditSearchController,
            textInputAction: TextInputAction.search,
            onSubmitted: (_) => _loadAudit(page: 1),
            decoration: InputDecoration(
              hintText: 'ابحث بنوع الحدث أو الهدف',
              prefixIcon: const Icon(Icons.search),
              suffixIcon: IconButton(
                tooltip: 'بحث',
                onPressed: () => _loadAudit(page: 1),
                icon: const Icon(Icons.arrow_forward),
              ),
            ),
          ),
          const SizedBox(height: 8),
          Row(children: [
            Text('عدد الأحداث: $_auditTotal',
                style: const TextStyle(color: Colors.white70)),
            const Spacer(),
            IconButton(
              tooltip: 'تحديث السجل',
              onPressed:
                  _auditLoading ? null : () => _loadAudit(page: _auditPage),
              icon: const Icon(Icons.refresh),
            ),
          ]),
          if (_auditLoading) const LinearProgressIndicator(),
          if (_auditError.isNotEmpty)
            _emptyState('تعذر تحميل سجل النشاط', _auditError),
          if (_auditEvents.isEmpty && !_auditLoading)
            _emptyState(
              'لا توجد أحداث مسجلة',
              'ستظهر هنا تغييرات مساحة العمل والمهام والموافقات',
            )
          else
            ..._auditEvents.map((event) {
              final created = (event['created_at'] ?? '').toString();
              final details = event['details'] is Map
                  ? Map<String, dynamic>.from(event['details'] as Map)
                  : <String, dynamic>{};
              return Card(
                margin: const EdgeInsets.only(bottom: 9),
                child: Padding(
                  padding: const EdgeInsets.all(14),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        (event['event_type'] ?? 'event').toString(),
                        style: const TextStyle(
                          fontWeight: FontWeight.bold,
                          color: _gold,
                        ),
                      ),
                      const SizedBox(height: 5),
                      Text(
                        'الهدف: ${event['target_type'] ?? '-'} / ${event['target_id'] ?? '-'}',
                        style: const TextStyle(
                            fontSize: 12, color: Colors.white70),
                      ),
                      if (details.isNotEmpty)
                        Text(
                          details.entries
                              .map((entry) => '${entry.key}: ${entry.value}')
                              .join(' • '),
                          maxLines: 3,
                          overflow: TextOverflow.ellipsis,
                          style: const TextStyle(
                            fontSize: 11,
                            color: Colors.white54,
                          ),
                        ),
                      if (created.isNotEmpty)
                        Align(
                          alignment: AlignmentDirectional.centerStart,
                          child: Text(
                            created,
                            style: const TextStyle(
                              fontSize: 10,
                              color: Colors.white38,
                            ),
                          ),
                        ),
                    ],
                  ),
                ),
              );
            }),
          if (_auditTotalPages > 1)
            Row(
              mainAxisAlignment: MainAxisAlignment.center,
              children: [
                IconButton(
                  tooltip: 'السابق',
                  onPressed: _auditPage > 1 && !_auditLoading
                      ? () => _loadAudit(page: _auditPage - 1)
                      : null,
                  icon: const Icon(Icons.chevron_right),
                ),
                Text('$_auditPage / $_auditTotalPages'),
                IconButton(
                  tooltip: 'التالي',
                  onPressed: _auditPage < _auditTotalPages && !_auditLoading
                      ? () => _loadAudit(page: _auditPage + 1)
                      : null,
                  icon: const Icon(Icons.chevron_left),
                ),
              ],
            ),
        ],
      );

  Widget _emptyState(String title, String subtitle) => Card(
        child: Padding(
          padding: const EdgeInsets.all(24),
          child: Column(
            children: [
              const Icon(Icons.inbox_outlined, color: Colors.white38, size: 36),
              const SizedBox(height: 10),
              Text(title, style: const TextStyle(fontWeight: FontWeight.bold)),
              const SizedBox(height: 5),
              Text(
                subtitle,
                textAlign: TextAlign.center,
                style: const TextStyle(color: Colors.white60, fontSize: 12),
              ),
            ],
          ),
        ),
      );
}
), '');
    if (!isValidAdminApiBase(base)) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(
          content: Text('أدخل عنوان HTTPS صحيحًا لخادم الإدارة'),
        ),
      );
      return;
    }

    final prefs = await SharedPreferences.getInstance();
    await prefs.setString('barq_admin_api_base', base);
    if (!mounted) return;

    // Let the modal route and its inherited dependencies finish teardown
    // before _load triggers setState and rebuilds the application screen.
    await WidgetsBinding.instance.endOfFrame;
    if (!mounted) return;
    await _load();
  }

  Future<String> _requestImageAnalysis(
    Uint8List bytes,
    String mimeType,
    String prompt,
  ) async {
    if (_apiBase.isEmpty || _token.isEmpty || !isValidAdminApiBase(_apiBase)) {
      throw Exception('أكمل إعداد اتصال HTTPS وجلسة المالك أولًا');
    }
    if (bytes.isEmpty || bytes.length > 4 * 1024 * 1024) {
      throw Exception('حجم الصورة يجب ألا يتجاوز 4 ميغابايت');
    }
    final response = await http
        .post(
          Uri.parse(_base + '/v1/brain/vision'),
          headers: _headers,
          body: jsonEncode({
            'prompt': prompt.trim().isEmpty
                ? 'حلل هذه الصورة واشرح ما يظهر فيها.'
                : prompt.trim(),
            'image': 'data:' + mimeType + ';base64,' + base64Encode(bytes),
          }),
        )
        .timeout(const Duration(seconds: 90));
    dynamic data;
    try {
      data = jsonDecode(response.body);
    } on FormatException {
      throw Exception(
        'استجابة الخادم غير مفهومة؛ تحقق من اتصال Preview ثم أعد المحاولة',
      );
    }
    if (response.statusCode != 200) {
      final message = data is Map && data['error'] == 'admin_ai_unavailable'
          ? 'خدمة الذكاء الاصطناعي غير مهيأة على الخادم بعد'
          : data is Map && data['error'] == 'vision_model_license_required'
              ? 'يلزم تفعيل اتفاقية ترخيص نموذج الرؤية في حساب Cloudflare قبل استخدام تحليل الصور'
              : data is Map && data['error'] == 'image_too_large'
                  ? 'الصورة أكبر من الحد المسموح'
                  : data is Map && data['error'] == 'invalid_image_or_prompt'
                      ? 'صيغة الصورة غير مدعومة أو لا يطابق محتواها نوعها؛ استخدم JPEG أو PNG أو WebP'
                      : data is Map && data['error'] == 'vision_analysis_failed'
                          ? 'تعذر على نموذج الرؤية تحليل الصورة؛ جرّب صورة أوضح أو أعد المحاولة'
                          : 'تعذر تحليل الصورة (' +
                              response.statusCode.toString() +
                              ')';
      throw Exception(message);
    }
    final answer = data is Map ? (data['answer'] ?? '').toString().trim() : '';
    if (answer.isEmpty) throw Exception('لم يُرجع المساعد نتيجة');
    return answer;
  }

  Future<Uint8List> _requestImageGeneration(String prompt) async {
    if (_apiBase.isEmpty || _token.isEmpty || !isValidAdminApiBase(_apiBase)) {
      throw Exception('أكمل إعداد اتصال HTTPS وجلسة المالك أولًا');
    }
    final response = await http
        .post(
          Uri.parse(_base + '/v1/brain/generate-image'),
          headers: _headers,
          body: jsonEncode({'prompt': prompt.trim()}),
        )
        .timeout(const Duration(seconds: 180));
    dynamic data;
    try {
      data = jsonDecode(response.body);
    } on FormatException {
      throw Exception(
        'استجابة الخادم غير مفهومة؛ تحقق من اتصال Preview ثم أعد المحاولة',
      );
    }
    if (response.statusCode != 200) {
      final message = data is Map && data['error'] == 'admin_ai_unavailable'
          ? 'خدمة الذكاء الاصطناعي غير مهيأة على الخادم بعد'
          : data is Map && data['error'] == 'invalid_image_prompt'
              ? 'اكتب وصفًا للصورة لا يتجاوز 1600 حرف'
              : data is Map &&
                      data['error'] == 'image_generation_model_terms_required'
                  ? 'يلزم قبول شروط نموذج إنشاء الصور في حساب Cloudflare قبل استخدامه'
                  : data is Map && data['error'] == 'image_generation_failed'
                      ? 'تعذر إنشاء الصورة؛ تحقق من تفعيل Workers AI ثم أعد المحاولة'
                      : 'تعذر إنشاء الصورة (' +
                          response.statusCode.toString() +
                          ')';
      throw Exception(message);
    }
    final imageUri = data is Map ? (data['image'] ?? '').toString() : '';
    const prefix = 'data:image/jpeg;base64,';
    if (!imageUri.startsWith(prefix))
      throw Exception('لم يُرجع المساعد ملف صورة صالحًا');
    final bytes = base64Decode(imageUri.substring(prefix.length));
    if (bytes.length < 4 ||
        bytes.length > 8 * 1024 * 1024 ||
        bytes[0] != 0xff ||
        bytes[1] != 0xd8 ||
        bytes[2] != 0xff) {
      throw Exception('ملف الصورة الناتج غير صالح أو يتجاوز الحجم المسموح');
    }
    return bytes;
  }

  Future<void> _showBrainChat() async {
    if (_token.isEmpty || !_online) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(
          content: Text('اتصل بخادم BARQ Admin أولًا لبدء محادثة محفوظة'),
        ),
      );
      return;
    }
    final prefs = await SharedPreferences.getInstance();
    String? conversationId =
        prefs.getString('barq_admin_brain_conversation_id');
    final controller = TextEditingController();
    final messages = <Map<String, String>>[];
    var sending = false;

    if (conversationId != null && conversationId.isNotEmpty) {
      try {
        final history = await _getJson(
          '/v1/brain/conversations/$conversationId/messages',
        );
        for (final item in (history['messages'] as List? ?? const [])) {
          if (item is Map) {
            var content = (item['content'] ?? '').toString();
            final sources = item['sources'];
            if (sources is List && sources.isNotEmpty) {
              final references = sources.whereType<Map>().map((source) {
                final path = (source['sourcePath'] ?? '').toString();
                final revision = (source['sourceRevision'] ?? '').toString();
                return revision.isEmpty
                    ? '• ' + path
                    : '• ' + path + ' @ ' + revision;
              }).join('\\n');
              content += '\\n\\nالمصادر التي استند إليها:\\n' + references;
            }
            messages.add({
              'role': (item['role'] ?? 'assistant').toString(),
              'content': content,
            });
          }
        }
      } catch (_) {
        conversationId = null;
        await prefs.remove('barq_admin_brain_conversation_id');
      }
    }

    await showDialog<void>(
      context: context,
      barrierDismissible: false,
      builder: (dialogContext) => StatefulBuilder(
        builder: (dialogContext, setDialogState) {
          Future<void> sendMessage() async {
            final prompt = controller.text.trim();
            if (prompt.isEmpty || sending) return;
            controller.clear();
            setDialogState(() {
              messages.add({'role': 'user', 'content': prompt});
              sending = true;
            });
            try {
              Future<http.Response> submit() => http
                  .post(
                    Uri.parse(_base + '/v1/brain/chat'),
                    headers: _headers,
                    body: jsonEncode({
                      'message': prompt,
                      if (conversationId != null)
                        'conversationId': conversationId,
                    }),
                  )
                  .timeout(const Duration(seconds: 90));
              var response = await submit();
              if (response.statusCode == 401 && await _refreshSession()) {
                response = await submit();
              }
              final data = Map<String, dynamic>.from(
                jsonDecode(response.body) as Map,
              );
              final returnedConversationId =
                  (data['conversationId'] ?? '').toString();
              if (returnedConversationId.isNotEmpty) {
                conversationId = returnedConversationId;
                await prefs.setString(
                  'barq_admin_brain_conversation_id',
                  returnedConversationId,
                );
              }
              if (response.statusCode != 200) {
                throw Exception(
                  (data['error'] ?? 'تعذر الحصول على رد المساعد').toString(),
                );
              }
              if (conversationId == null || conversationId!.isEmpty) {
                throw Exception('لم يُرجع الخادم رقم المحادثة');
              }
              var answer = (data['answer'] ?? '').toString();
              final sources = data['sources'];
              if (sources is List && sources.isNotEmpty) {
                final references = sources.whereType<Map>().map((source) {
                  final path = (source['sourcePath'] ?? '').toString();
                  final revision = (source['sourceRevision'] ?? '').toString();
                  return revision.isEmpty
                      ? '• ' + path
                      : '• ' + path + ' @ ' + revision;
                }).join('\n');
                answer += '\n\nالمصادر التي استند إليها:\n' + references;
              }
              setDialogState(() {
                messages.add({'role': 'assistant', 'content': answer});
              });
            } catch (error) {
              setDialogState(() {
                messages.add({
                  'role': 'error',
                  'content': error.toString().replaceFirst('Exception: ', ''),
                });
              });
            } finally {
              setDialogState(() => sending = false);
            }
          }

          return Dialog(
            insetPadding: const EdgeInsets.all(12),
            child: SizedBox(
              width: 620,
              height: MediaQuery.of(dialogContext).size.height * .82,
              child: Padding(
                padding: const EdgeInsets.all(14),
                child: Column(
                  children: [
                    Row(
                      children: [
                        const CircleAvatar(
                          backgroundColor: Color(0x332785FF),
                          child: Icon(Icons.auto_awesome, color: _blue),
                        ),
                        const SizedBox(width: 10),
                        const Expanded(
                          child: Text(
                            'محادثة BARQ Brain',
                            style: TextStyle(
                                fontWeight: FontWeight.bold, fontSize: 17),
                          ),
                        ),
                        TextButton(
                          onPressed: sending
                              ? null
                              : () async {
                                  conversationId = null;
                                  messages.clear();
                                  await prefs.remove(
                                      'barq_admin_brain_conversation_id');
                                  setDialogState(() {});
                                },
                          child: const Text('محادثة جديدة'),
                        ),
                        IconButton(
                          onPressed: sending
                              ? null
                              : () => Navigator.pop(dialogContext),
                          icon: const Icon(Icons.close),
                        ),
                      ],
                    ),
                    const Divider(),
                    Expanded(
                      child: messages.isEmpty
                          ? const Center(
                              child: Text(
                                'ابدأ بسؤالي عن برق أو اطلب مني مراجعة مشكلة أو بناء ميزة. سأستند إلى مصادر المشروع المفهرسة وأوضح ما لم أتحقق منه.',
                                textAlign: TextAlign.center,
                              ),
                            )
                          : ListView.builder(
                              itemCount: messages.length,
                              itemBuilder: (context, index) {
                                final item = messages[index];
                                final role = item['role'];
                                final isOwner = role == 'user';
                                final isError = role == 'error';
                                return Align(
                                  alignment: isOwner
                                      ? Alignment.centerLeft
                                      : Alignment.centerRight,
                                  child: Container(
                                    constraints:
                                        const BoxConstraints(maxWidth: 520),
                                    margin:
                                        const EdgeInsets.symmetric(vertical: 5),
                                    padding: const EdgeInsets.all(12),
                                    decoration: BoxDecoration(
                                      color: isError
                                          ? Colors.red.withValues(alpha: .15)
                                          : isOwner
                                              ? _blue.withValues(alpha: .20)
                                              : _surface,
                                      borderRadius: BorderRadius.circular(14),
                                    ),
                                    child:
                                        SelectableText(item['content'] ?? ''),
                                  ),
                                );
                              },
                            ),
                    ),
                    if (sending)
                      const Padding(
                        padding: EdgeInsets.symmetric(vertical: 8),
                        child: Row(
                          children: [
                            SizedBox(
                              width: 16,
                              height: 16,
                              child: CircularProgressIndicator(strokeWidth: 2),
                            ),
                            SizedBox(width: 10),
                            Text('BARQ Brain يراجع سياق المشروع ويكتب الرد...'),
                          ],
                        ),
                      ),
                    const SizedBox(height: 8),
                    TextField(
                      controller: controller,
                      minLines: 1,
                      maxLines: 4,
                      textInputAction: TextInputAction.newline,
                      decoration: const InputDecoration(
                        hintText: 'اكتب رسالتك إلى BARQ Brain...',
                      ),
                    ),
                    const SizedBox(height: 8),
                    SizedBox(
                      width: double.infinity,
                      child: FilledButton.icon(
                        onPressed: sending ? null : sendMessage,
                        icon: const Icon(Icons.send),
                        label: const Text('إرسال'),
                      ),
                    ),
                  ],
                ),
              ),
            ),
          );
        },
      ),
    );
    controller.dispose();
  }

  Future<void> _showImageGeneration() async {
    if (_apiBase.isEmpty || _token.isEmpty) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('اضبط اتصال الخادم وجلسة المالك أولًا')),
      );
      return;
    }
    final promptController = TextEditingController();
    Uint8List? generatedBytes;
    bool busy = false;
    await showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      backgroundColor: _surface,
      builder: (sheetContext) => StatefulBuilder(
        builder: (context, setSheetState) => SafeArea(
          child: Padding(
            padding: EdgeInsets.fromLTRB(
              18,
              18,
              18,
              MediaQuery.of(context).viewInsets.bottom + 20,
            ),
            child: ConstrainedBox(
              constraints: BoxConstraints(
                maxHeight: MediaQuery.of(context).size.height * .86,
              ),
              child: SingleChildScrollView(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    const Text(
                      'إنشاء صورة مع BARQ Brain',
                      style: TextStyle(
                        fontSize: 20,
                        fontWeight: FontWeight.bold,
                      ),
                    ),
                    const SizedBox(height: 8),
                    const Text(
                      'اكتب وصفًا واضحًا للصورة. سيُنشئها المساعد ثم يعرضها هنا لتتمكن من مشاركتها أو إرسالها من هاتفك.',
                      style: TextStyle(color: Colors.white60, fontSize: 12),
                    ),
                    const SizedBox(height: 14),
                    TextField(
                      controller: promptController,
                      maxLines: 4,
                      maxLength: 1600,
                      decoration: const InputDecoration(
                        labelText: 'صف الصورة التي تريد إنشاءها',
                        hintText:
                            'مثال: مشهد سينمائي لمدينة مستقبلية يضيئها البرق الأزرق...',
                      ),
                    ),
                    if (generatedBytes != null) ...[
                      const SizedBox(height: 10),
                      ClipRRect(
                        borderRadius: BorderRadius.circular(16),
                        child: Image.memory(
                          generatedBytes!,
                          fit: BoxFit.contain,
                          height: 300,
                          width: double.infinity,
                        ),
                      ),
                      const SizedBox(height: 10),
                      OutlinedButton.icon(
                        onPressed: () async {
                          try {
                            await Share.shareXFiles([
                              XFile.fromData(
                                generatedBytes!,
                                mimeType: 'image/jpeg',
                                name: 'barq-brain-image.jpg',
                              ),
                            ], text: 'صورة أنشأها BARQ Brain');
                          } catch (error) {
                            if (mounted)
                              ScaffoldMessenger.of(this.context).showSnackBar(
                                SnackBar(
                                  content: Text(
                                    'تعذرت مشاركة الصورة: ' + error.toString(),
                                  ),
                                ),
                              );
                          }
                        },
                        icon: const Icon(Icons.share_outlined),
                        label: const Text('مشاركة الصورة أو إرسالها'),
                      ),
                    ],
                    const SizedBox(height: 12),
                    FilledButton.icon(
                      onPressed: busy
                          ? null
                          : () async {
                              final prompt = promptController.text.trim();
                              if (prompt.isEmpty) {
                                ScaffoldMessenger.of(this.context).showSnackBar(
                                  const SnackBar(
                                    content: Text('اكتب وصف الصورة أولًا'),
                                  ),
                                );
                                return;
                              }
                              setSheetState(() {
                                busy = true;
                                generatedBytes = null;
                              });
                              try {
                                final image = await _requestImageGeneration(
                                  prompt,
                                );
                                if (sheetContext.mounted)
                                  setSheetState(() {
                                    generatedBytes = image;
                                    busy = false;
                                  });
                              } catch (error) {
                                if (sheetContext.mounted)
                                  setSheetState(() => busy = false);
                                if (mounted)
                                  ScaffoldMessenger.of(this.context)
                                      .showSnackBar(
                                    SnackBar(
                                      content: Text(
                                        error.toString().replaceFirst(
                                              'Exception: ',
                                              '',
                                            ),
                                      ),
                                    ),
                                  );
                              }
                            },
                      icon: busy
                          ? const SizedBox(
                              width: 18,
                              height: 18,
                              child: CircularProgressIndicator(strokeWidth: 2),
                            )
                          : const Icon(Icons.auto_awesome),
                      label: Text(
                        busy
                            ? 'جارٍ إنشاء الصورة...'
                            : generatedBytes == null
                                ? 'أنشئ الصورة'
                                : 'أنشئ صورة أخرى',
                      ),
                    ),
                    const SizedBox(height: 8),
                    TextButton(
                      onPressed:
                          busy ? null : () => Navigator.pop(sheetContext),
                      child: const Text('إغلاق'),
                    ),
                  ],
                ),
              ),
            ),
          ),
        ),
      ),
    );
    promptController.dispose();
  }

  Future<void> _showVisionAnalysis() async {
    if (_apiBase.isEmpty || _token.isEmpty) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('اضبط اتصال الخادم وجلسة المالك أولًا')),
      );
      return;
    }
    final picker = ImagePicker();
    final promptController = TextEditingController(
      text: 'حلل الصورة بالتفصيل، واشرح العناصر المهمة وأي نص ظاهر فيها.',
    );
    Uint8List? selectedBytes;
    String selectedMime = 'image/jpeg';
    String selectedName = '';
    bool busy = false;
    String? result;
    await showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      backgroundColor: _surface,
      builder: (sheetContext) => StatefulBuilder(
        builder: (context, setSheetState) => SafeArea(
          child: Padding(
            padding: EdgeInsets.fromLTRB(
              18,
              18,
              18,
              MediaQuery.of(context).viewInsets.bottom + 20,
            ),
            child: ConstrainedBox(
              constraints: BoxConstraints(
                maxHeight: MediaQuery.of(context).size.height * .82,
              ),
              child: SingleChildScrollView(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    const Text(
                      'تحليل صورة مع BARQ Brain',
                      style: TextStyle(
                        fontSize: 20,
                        fontWeight: FontWeight.bold,
                      ),
                    ),
                    const SizedBox(height: 8),
                    const Text(
                      'اختر صورة من المعرض أو التقط صورة بالكاميرا. الحد الأقصى 4 ميغابايت، ولا تُحفظ الصورة على الخادم.',
                      style: TextStyle(color: Colors.white60, fontSize: 12),
                    ),
                    const SizedBox(height: 14),
                    if (selectedBytes == null)
                      Container(
                        height: 150,
                        decoration: BoxDecoration(
                          color: const Color(0xFF202B42),
                          borderRadius: BorderRadius.circular(16),
                        ),
                        child: const Column(
                          mainAxisAlignment: MainAxisAlignment.center,
                          children: [
                            Icon(
                              Icons.add_photo_alternate_outlined,
                              size: 42,
                              color: Colors.white54,
                            ),
                            SizedBox(height: 8),
                            Text(
                              'لم يتم اختيار صورة بعد',
                              style: TextStyle(color: Colors.white60),
                            ),
                          ],
                        ),
                      )
                    else
                      ClipRRect(
                        borderRadius: BorderRadius.circular(14),
                        child: Image.memory(
                          selectedBytes!,
                          height: 210,
                          fit: BoxFit.contain,
                        ),
                      ),
                    if (selectedName.isNotEmpty) ...[
                      const SizedBox(height: 6),
                      Text(
                        selectedName,
                        textAlign: TextAlign.center,
                        style: const TextStyle(
                          fontSize: 11,
                          color: Colors.white54,
                        ),
                      ),
                    ],
                    const SizedBox(height: 10),
                    Row(
                      children: [
                        Expanded(
                          child: OutlinedButton.icon(
                            onPressed: busy
                                ? null
                                : () async {
                                    final file = await picker.pickImage(
                                      source: ImageSource.gallery,
                                      imageQuality: 82,
                                      maxWidth: 1920,
                                      maxHeight: 1920,
                                    );
                                    if (file == null) return;
                                    final bytes = await file.readAsBytes();
                                    final ext =
                                        file.name.toLowerCase().split('.').last;
                                    final mime = ext == 'png'
                                        ? 'image/png'
                                        : ext == 'webp'
                                            ? 'image/webp'
                                            : (ext == 'jpg' || ext == 'jpeg')
                                                ? 'image/jpeg'
                                                : '';
                                    if (mime.isEmpty) {
                                      ScaffoldMessenger.of(this.context)
                                          .showSnackBar(
                                        const SnackBar(
                                          content: Text(
                                            'صيغة الصورة غير مدعومة؛ استخدم JPEG أو PNG أو WebP',
                                          ),
                                        ),
                                      );
                                      return;
                                    }
                                    if (bytes.length > 4 * 1024 * 1024) {
                                      ScaffoldMessenger.of(
                                        this.context,
                                      ).showSnackBar(
                                        const SnackBar(
                                          content: Text(
                                            'اختر صورة لا تتجاوز 4 ميغابايت',
                                          ),
                                        ),
                                      );
                                      return;
                                    }
                                    setSheetState(() {
                                      selectedBytes = bytes;
                                      selectedMime = mime;
                                      selectedName = file.name;
                                    });
                                  },
                            icon: const Icon(Icons.photo_library_outlined),
                            label: const Text('المعرض'),
                          ),
                        ),
                        const SizedBox(width: 8),
                        Expanded(
                          child: OutlinedButton.icon(
                            onPressed: busy
                                ? null
                                : () async {
                                    final file = await picker.pickImage(
                                      source: ImageSource.camera,
                                      imageQuality: 82,
                                      maxWidth: 1920,
                                      maxHeight: 1920,
                                    );
                                    if (file == null) return;
                                    final bytes = await file.readAsBytes();
                                    final ext =
                                        file.name.toLowerCase().split('.').last;
                                    final mime = ext == 'png'
                                        ? 'image/png'
                                        : ext == 'webp'
                                            ? 'image/webp'
                                            : (ext == 'jpg' || ext == 'jpeg')
                                                ? 'image/jpeg'
                                                : '';
                                    if (mime.isEmpty) {
                                      ScaffoldMessenger.of(this.context)
                                          .showSnackBar(
                                        const SnackBar(
                                          content: Text(
                                            'صيغة الصورة غير مدعومة؛ استخدم JPEG أو PNG أو WebP',
                                          ),
                                        ),
                                      );
                                      return;
                                    }
                                    if (bytes.length > 4 * 1024 * 1024) {
                                      ScaffoldMessenger.of(
                                        this.context,
                                      ).showSnackBar(
                                        const SnackBar(
                                          content: Text(
                                            'اختر صورة لا تتجاوز 4 ميغابايت',
                                          ),
                                        ),
                                      );
                                      return;
                                    }
                                    setSheetState(() {
                                      selectedBytes = bytes;
                                      selectedMime = mime;
                                      selectedName = file.name;
                                    });
                                  },
                            icon: const Icon(Icons.camera_alt_outlined),
                            label: const Text('الكاميرا'),
                          ),
                        ),
                      ],
                    ),
                    const SizedBox(height: 12),
                    TextField(
                      controller: promptController,
                      maxLines: 3,
                      maxLength: 2000,
                      decoration: const InputDecoration(
                        labelText: 'ماذا تريد أن تعرف عن الصورة؟',
                      ),
                    ),
                    const SizedBox(height: 14),
                    FilledButton.icon(
                      onPressed: busy || selectedBytes == null
                          ? null
                          : () async {
                              setSheetState(() => busy = true);
                              try {
                                result = await _requestImageAnalysis(
                                  selectedBytes!,
                                  selectedMime,
                                  promptController.text,
                                );
                                if (sheetContext.mounted)
                                  Navigator.pop(sheetContext);
                                if (mounted && result != null) {
                                  await showDialog<void>(
                                    context: this.context,
                                    builder: (dialogContext) => AlertDialog(
                                      title: const Text('نتيجة تحليل الصورة'),
                                      content: SingleChildScrollView(
                                        child: SelectableText(result!),
                                      ),
                                      actions: [
                                        TextButton(
                                          onPressed: () =>
                                              Navigator.pop(dialogContext),
                                          child: const Text('إغلاق'),
                                        ),
                                      ],
                                    ),
                                  );
                                }
                              } catch (error) {
                                setSheetState(() => busy = false);
                                if (mounted)
                                  ScaffoldMessenger.of(this.context)
                                      .showSnackBar(
                                    SnackBar(
                                      content: Text(
                                        error.toString().replaceFirst(
                                              'Exception: ',
                                              '',
                                            ),
                                      ),
                                    ),
                                  );
                              }
                            },
                      icon: busy
                          ? const SizedBox(
                              width: 18,
                              height: 18,
                              child: CircularProgressIndicator(strokeWidth: 2),
                            )
                          : const Icon(Icons.auto_awesome),
                      label: Text(
                        busy ? 'جارٍ تحليل الصورة...' : 'حلّل الصورة',
                      ),
                    ),
                  ],
                ),
              ),
            ),
          ),
        ),
      ),
    );
    promptController.dispose();
  }

  Future<void> _showCreateTask({bool assistant = false}) async {
    final titleController = TextEditingController();
    final descriptionController = TextEditingController();
    final result = await showModalBottomSheet<bool>(
      context: context,
      isScrollControlled: true,
      backgroundColor: _surface,
      builder: (context) => Padding(
        padding: EdgeInsets.fromLTRB(
          20,
          20,
          20,
          MediaQuery.of(context).viewInsets.bottom + 24,
        ),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text(
              assistant ? 'مهمة جديدة إلى BARQ Brain' : 'إضافة مهمة',
              style: const TextStyle(fontSize: 20, fontWeight: FontWeight.bold),
            ),
            const SizedBox(height: 14),
            TextField(
              controller: titleController,
              autofocus: true,
              decoration: InputDecoration(
                labelText: assistant
                    ? 'ما الذي تريد من المساعد إنجازه؟'
                    : 'عنوان المهمة',
              ),
            ),
            const SizedBox(height: 12),
            TextField(
              controller: descriptionController,
              maxLines: 4,
              decoration: const InputDecoration(labelText: 'التفاصيل والسياق'),
            ),
            const SizedBox(height: 16),
            FilledButton(
              onPressed: () => Navigator.pop(context, true),
              child: const Text('حفظ المهمة'),
            ),
          ],
        ),
      ),
    );
    if (result == true) {
      final title = titleController.text.trim();
      final details = descriptionController.text.trim();
      await _createTask(
        assistant && !title.startsWith('BARQ Brain')
            ? 'BARQ Brain: ' + title
            : title,
        details,
      );
    }
    titleController.dispose();
    descriptionController.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(
        title: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            const Text(
              'BARQ Admin',
              style: TextStyle(fontWeight: FontWeight.w800, letterSpacing: .2),
            ),
            Text(
              _connectionMessage,
              style: TextStyle(
                fontSize: 11,
                color: _online ? const Color(0xFF6DD6A4) : Colors.white60,
              ),
            ),
          ],
        ),
        actions: [
          PopupMenuButton<String>(
            tooltip: 'مساحة النمو والإطلاق',
            icon: const Icon(Icons.rocket_launch_outlined),
            onSelected: (value) {
              final target = switch (value) {
                'readiness' => 7,
                'campaigns' => 8,
                _ => 9,
              };
              setState(() => _tab = target);
              if (value == 'readiness') _loadLaunchReadiness();
              if (value == 'campaigns') _loadCampaignDrafts();
              if (value == 'metrics') _loadGrowthMetrics();
            },
            itemBuilder: (context) => const [
              PopupMenuItem(
                value: 'readiness',
                child: Text('جاهزية الإطلاق'),
              ),
              PopupMenuItem(
                value: 'campaigns',
                child: Text('مسودات التسويق'),
              ),
              PopupMenuItem(
                value: 'metrics',
                child: Text('مؤشرات النمو'),
              ),
            ],
          ),
          IconButton(
            tooltip: 'إعدادات الاتصال',
            onPressed: _showSettings,
            icon: const Icon(Icons.settings_outlined),
          ),
          IconButton(
            tooltip: 'الأجهزة',
            onPressed: _token.isEmpty ? null : _showDevices,
            icon: const Icon(Icons.devices_outlined),
          ),
          IconButton(
            tooltip: 'إنهاء الجلسة',
            onPressed: _token.isEmpty ? null : _logout,
            icon: const Icon(Icons.logout),
          ),
          const SizedBox(width: 6),
        ],
      ),
      body: RefreshIndicator(
        onRefresh: _load,
        child: _loading && _tasks.isEmpty
            ? const Center(child: CircularProgressIndicator())
            : IndexedStack(
                index: _tab,
                children: [
                  _dashboard(),
                  _tasksView(),
                  _approvalsView(),
                  _auditView(),
                  _platformUsersView(),
                  _platformGroupsView(),
                  _platformOverviewView(),
                  _launchReadinessView(),
                  _campaignDraftsView(),
                  _growthMetricsView(),
                  _brainDiagnosisView(),
                  _platformScheduleView(),
                ],
              ),
      ),
      floatingActionButton: _tab == 1
          ? FloatingActionButton.extended(
              onPressed: () => _showCreateTask(),
              icon: const Icon(Icons.add),
              label: const Text('مهمة جديدة'),
            )
          : _tab == 0
              ? FloatingActionButton.extended(
                  onPressed: () => _showCreateTask(assistant: true),
                  icon: const Icon(Icons.bolt),
                  label: const Text('اسأل BARQ Brain'),
                )
              : null,
      bottomNavigationBar: NavigationBar(
        selectedIndex: _tab < 7 ? _tab : 0,
        onDestinationSelected: (value) {
          setState(() => _tab = value);
          if (value == 4) _loadPlatformUsers(page: 1);
          if (value == 5) _loadPlatformGroups(page: 1);
          if (value == 6) _loadPlatformOverview();
        },
        destinations: const [
          NavigationDestination(
            icon: Icon(Icons.dashboard_outlined),
            selectedIcon: Icon(Icons.dashboard),
            label: 'الرئيسية',
          ),
          NavigationDestination(icon: Icon(Icons.task_alt), label: 'المهام'),
          NavigationDestination(
            icon: Icon(Icons.verified_user_outlined),
            label: 'الموافقات',
          ),
          NavigationDestination(
            icon: Icon(Icons.receipt_long_outlined),
            label: 'السجل',
          ),
          NavigationDestination(
            icon: Icon(Icons.people_outline),
            selectedIcon: Icon(Icons.people),
            label: 'المستخدمون',
          ),
          NavigationDestination(
            icon: Icon(Icons.groups_outlined),
            selectedIcon: Icon(Icons.groups),
            label: 'المجموعات',
          ),
          NavigationDestination(
            icon: Icon(Icons.admin_panel_settings_outlined),
            selectedIcon: Icon(Icons.admin_panel_settings),
            label: 'إدارة المنصة',
          ),
        ],
      ),
    );
  }

  Future<void> _loadLaunchReadiness() async {
    final requestVersion = ++_launchReadinessRequestVersion;
    if (_token.isEmpty) {
      if (!mounted) return;
      setState(() {
        _launchReadinessItems = defaultLaunchReadinessItems();
        _launchReadinessLoading = false;
        _launchReadinessError = 'سجّل الدخول بحساب المالك لمزامنة لوحة الإطلاق';
      });
      return;
    }
    setState(() {
      _launchReadinessLoading = true;
      _launchReadinessError = '';
    });
    try {
      final data = await _getJson('/v1/launch/readiness');
      if (!mounted || requestVersion != _launchReadinessRequestVersion) return;
      final rawItems = data['items'] as List? ?? const [];
      setState(() {
        _launchReadinessItems = rawItems
            .whereType<Map>()
            .map((item) => LaunchReadinessItem.fromJson(
                  Map<String, dynamic>.from(item),
                ))
            .toList(growable: false);
      });
    } catch (error) {
      if (!mounted || requestVersion != _launchReadinessRequestVersion) return;
      setState(() {
        _launchReadinessError =
            error.toString().replaceFirst('Exception: ', '');
      });
    } finally {
      if (mounted && requestVersion == _launchReadinessRequestVersion) {
        setState(() => _launchReadinessLoading = false);
      }
    }
  }

  Future<void> _editLaunchReadiness(LaunchReadinessItem item) async {
    if (_token.isEmpty || item.id.isEmpty || item.id == 'release_approval')
      return;
    final evidenceController = TextEditingController(text: item.evidence);
    var selectedStatus =
        item.status == LaunchReadinessStatus.ownerApprovalRequired
            ? LaunchReadinessStatus.notStarted.wireValue
            : item.status.wireValue;
    final result = await showDialog<Map<String, String>>(
      context: context,
      builder: (dialogContext) => StatefulBuilder(
        builder: (dialogContext, setDialogState) => AlertDialog(
          title: const Text('تحديث بند جاهزية الإطلاق'),
          content: SingleChildScrollView(
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Text(item.title,
                    style: const TextStyle(fontWeight: FontWeight.bold)),
                const SizedBox(height: 12),
                DropdownButtonFormField<String>(
                  initialValue: selectedStatus,
                  decoration: const InputDecoration(labelText: 'الحالة'),
                  items: [
                    DropdownMenuItem(
                      value: LaunchReadinessStatus.notStarted.wireValue,
                      child: Text(LaunchReadinessStatus.notStarted.label),
                    ),
                    DropdownMenuItem(
                      value: LaunchReadinessStatus.inProgress.wireValue,
                      child: Text(LaunchReadinessStatus.inProgress.label),
                    ),
                    DropdownMenuItem(
                      value: LaunchReadinessStatus.blocked.wireValue,
                      child: Text(LaunchReadinessStatus.blocked.label),
                    ),
                    DropdownMenuItem(
                      value: LaunchReadinessStatus.verified.wireValue,
                      child: Text(LaunchReadinessStatus.verified.label),
                    ),
                  ],
                  onChanged: (value) {
                    if (value != null) {
                      setDialogState(() => selectedStatus = value);
                    }
                  },
                ),
                const SizedBox(height: 12),
                TextField(
                  controller: evidenceController,
                  maxLines: 3,
                  maxLength: 1000,
                  decoration: const InputDecoration(
                    labelText: 'الدليل أو سبب العائق',
                    hintText: 'اكتب مرجع الاختبار أو وصف العائق',
                  ),
                ),
                const Text(
                  'عند اختيار «تم التحقق» يجب إرفاق دليل واضح. هذا لا يوافق على النشر.',
                  style: TextStyle(color: Colors.white60, fontSize: 11),
                ),
              ],
            ),
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.pop(dialogContext),
              child: const Text('إلغاء'),
            ),
            FilledButton(
              onPressed: () {
                final evidence = evidenceController.text.trim();
                if (selectedStatus ==
                        LaunchReadinessStatus.verified.wireValue &&
                    evidence.length < 8) {
                  ScaffoldMessenger.of(context).showSnackBar(
                    const SnackBar(
                      content: Text('أرفق دليلًا لا يقل عن 8 أحرف قبل التحقق'),
                    ),
                  );
                  return;
                }
                Navigator.pop(dialogContext, {
                  'status': selectedStatus,
                  'evidence': evidence,
                });
              },
              child: const Text('حفظ'),
            ),
          ],
        ),
      ),
    );
    evidenceController.dispose();
    if (result == null) return;
    try {
      final response = await http
          .patch(
            Uri.parse(
                _base + '/v1/launch/readiness/' + Uri.encodeComponent(item.id)),
            headers: _headers,
            body: jsonEncode(result),
          )
          .timeout(const Duration(seconds: 18));
      if (response.statusCode != 200) {
        final data = jsonDecode(response.body);
        final error = data is Map ? data['error']?.toString() : null;
        throw Exception(error == 'owner_release_approval_is_separate'
            ? 'اعتماد الإصدار النهائي يحتاج موافقة مستقلة خارج قائمة المتابعة'
            : 'تعذر حفظ بند الجاهزية');
      }
      final data = Map<String, dynamic>.from(jsonDecode(response.body) as Map);
      final updatedItem = LaunchReadinessItem.fromJson(
        Map<String, dynamic>.from(data['item'] as Map),
      );
      if (!mounted) return;
      setState(() {
        _launchReadinessItems = _launchReadinessItems
            .map((current) =>
                current.id == updatedItem.id ? updatedItem : current)
            .toList(growable: false);
      });
    } catch (error) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
            content: Text(error.toString().replaceFirst('Exception: ', '')),
          ),
        );
      }
    }
  }

  Future<void> _initializeLaunchReadiness() async {
    if (_token.isEmpty) {
      await _loadLaunchReadiness();
      return;
    }
    setState(() {
      _launchReadinessLoading = true;
      _launchReadinessError = '';
    });
    try {
      final response = await http
          .post(
            Uri.parse(_base + '/v1/launch/readiness/initialize'),
            headers: _headers,
          )
          .timeout(const Duration(seconds: 18));
      if (response.statusCode != 200) {
        throw Exception(
            'تعذر تهيئة لوحة الإطلاق؛ تحقق من تطبيق تحديث قاعدة البيانات');
      }
      final data = Map<String, dynamic>.from(jsonDecode(response.body) as Map);
      final rawItems = data['items'] as List? ?? const [];
      if (!mounted) return;
      setState(() {
        _launchReadinessItems = rawItems
            .whereType<Map>()
            .map((item) => LaunchReadinessItem.fromJson(
                  Map<String, dynamic>.from(item),
                ))
            .toList(growable: false);
      });
    } catch (error) {
      if (mounted) {
        setState(() => _launchReadinessError =
            error.toString().replaceFirst('Exception: ', ''));
      }
    } finally {
      if (mounted) setState(() => _launchReadinessLoading = false);
    }
  }

  Future<void> _loadGrowthMetrics() async {
    final requestVersion = ++_growthMetricsRequestVersion;
    if (_token.isEmpty) {
      if (!mounted) return;
      setState(() {
        _growthMetrics = [];
        _growthMetricsLoading = false;
        _growthMetricsError = 'سجّل الدخول بحساب المالك لعرض مؤشرات النمو';
      });
      return;
    }
    setState(() {
      _growthMetricsLoading = true;
      _growthMetricsError = '';
    });
    try {
      final data = await _getJson('/v1/launch/growth-metrics');
      if (!mounted || requestVersion != _growthMetricsRequestVersion) return;
      final rawMetrics = data['metrics'] as List? ?? const [];
      setState(() {
        _growthMetrics = rawMetrics
            .whereType<Map>()
            .map((item) => GrowthMetric.fromJson(
                  Map<String, dynamic>.from(item),
                ))
            .toList(growable: false);
      });
      await Future.wait([_loadGrowthFeedback(), _loadGrowthExperiments()]);
    } catch (error) {
      if (!mounted || requestVersion != _growthMetricsRequestVersion) return;
      setState(() => _growthMetricsError =
          error.toString().replaceFirst('Exception: ', ''));
    } finally {
      if (mounted && requestVersion == _growthMetricsRequestVersion) {
        setState(() => _growthMetricsLoading = false);
      }
    }
  }

  Future<void> _loadGrowthFeedback() async {
    if (_token.isEmpty) return;
    setState(() {
      _growthFeedbackLoading = true;
      _growthFeedbackError = '';
    });
    try {
      final data = await _getJson('/v1/launch/feedback');
      if (!mounted) return;
      setState(() {
        _growthFeedback = (data['feedback'] as List? ?? const [])
            .whereType<Map>()
            .map((item) => Map<String, dynamic>.from(item))
            .toList(growable: false);
      });
    } catch (error) {
      if (mounted)
        setState(() => _growthFeedbackError =
            error.toString().replaceFirst('Exception: ', ''));
    } finally {
      if (mounted) setState(() => _growthFeedbackLoading = false);
    }
  }

  Future<void> _loadGrowthExperiments() async {
    if (_token.isEmpty) return;
    setState(() {
      _growthExperimentsLoading = true;
      _growthExperimentsError = '';
    });
    try {
      final data = await _getJson('/v1/launch/experiments');
      if (!mounted) return;
      setState(() {
        _growthExperiments = (data['experiments'] as List? ?? const [])
            .whereType<Map>()
            .map((item) => Map<String, dynamic>.from(item))
            .toList(growable: false);
      });
    } catch (error) {
      if (mounted)
        setState(() => _growthExperimentsError =
            error.toString().replaceFirst('Exception: ', ''));
    } finally {
      if (mounted) setState(() => _growthExperimentsLoading = false);
    }
  }

  Future<void> _createGrowthFeedback() async {
    if (_token.isEmpty) return;
    final titleController = TextEditingController();
    final detailsController = TextEditingController();
    var category = 'product';
    final input = await showDialog<Map<String, String>>(
      context: context,
      builder: (dialogContext) => StatefulBuilder(
        builder: (dialogContext, setDialogState) => AlertDialog(
          title: const Text('تسجيل ملاحظة أو اقتراح'),
          content: SingleChildScrollView(
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                TextField(
                  controller: titleController,
                  maxLength: 160,
                  decoration: const InputDecoration(labelText: 'العنوان'),
                ),
                DropdownButtonFormField<String>(
                  initialValue: category,
                  decoration: const InputDecoration(labelText: 'التصنيف'),
                  items: const [
                    DropdownMenuItem(value: 'product', child: Text('المنتج')),
                    DropdownMenuItem(
                        value: 'usability', child: Text('سهولة الاستخدام')),
                    DropdownMenuItem(
                        value: 'reliability', child: Text('الاعتمادية')),
                    DropdownMenuItem(
                        value: 'marketing', child: Text('التسويق')),
                    DropdownMenuItem(value: 'other', child: Text('أخرى')),
                  ],
                  onChanged: (value) {
                    if (value != null) setDialogState(() => category = value);
                  },
                ),
                TextField(
                  controller: detailsController,
                  maxLength: 4000,
                  maxLines: 5,
                  decoration: const InputDecoration(labelText: 'التفاصيل'),
                ),
              ],
            ),
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.pop(dialogContext),
              child: const Text('إلغاء'),
            ),
            FilledButton(
              onPressed: () {
                if (titleController.text.trim().isEmpty ||
                    detailsController.text.trim().isEmpty) return;
                Navigator.pop(dialogContext, {
                  'title': titleController.text.trim(),
                  'details': detailsController.text.trim(),
                  'category': category,
                });
              },
              child: const Text('حفظ الملاحظة'),
            ),
          ],
        ),
      ),
    );
    titleController.dispose();
    detailsController.dispose();
    if (input == null) return;
    try {
      await http
          .post(
            Uri.parse(_base + '/v1/launch/feedback'),
            headers: _headers,
            body: jsonEncode(input),
          )
          .timeout(const Duration(seconds: 18))
          .then((response) {
        if (response.statusCode != 201) {
          throw Exception('تعذر حفظ الملاحظة');
        }
      });
      await _loadGrowthFeedback();
    } catch (error) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
              content: Text(error.toString().replaceFirst('Exception: ', ''))),
        );
      }
    }
  }

  Future<void> _createGrowthExperiment() async {
    if (_token.isEmpty) return;
    final titleController = TextEditingController();
    final hypothesisController = TextEditingController();
    final metricController = TextEditingController();
    final audienceController = TextEditingController();
    final input = await showDialog<Map<String, String>>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        title: const Text('مسودة تجربة نمو'),
        content: SingleChildScrollView(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              TextField(
                  controller: titleController,
                  maxLength: 160,
                  decoration: const InputDecoration(labelText: 'اسم التجربة')),
              TextField(
                  controller: hypothesisController,
                  maxLength: 2000,
                  maxLines: 3,
                  decoration: const InputDecoration(labelText: 'الفرضية')),
              TextField(
                  controller: metricController,
                  maxLength: 200,
                  decoration: const InputDecoration(labelText: 'مقياس النجاح')),
              TextField(
                  controller: audienceController,
                  maxLength: 500,
                  decoration: const InputDecoration(
                      labelText: 'الجمهور المستهدف (اختياري)')),
            ],
          ),
        ),
        actions: [
          TextButton(
              onPressed: () => Navigator.pop(dialogContext),
              child: const Text('إلغاء')),
          FilledButton(
            onPressed: () {
              if (titleController.text.trim().isEmpty ||
                  hypothesisController.text.trim().isEmpty ||
                  metricController.text.trim().isEmpty) return;
              Navigator.pop(dialogContext, {
                'title': titleController.text.trim(),
                'hypothesis': hypothesisController.text.trim(),
                'successMetric': metricController.text.trim(),
                'audience': audienceController.text.trim(),
              });
            },
            child: const Text('حفظ كمسودة'),
          ),
        ],
      ),
    );
    titleController.dispose();
    hypothesisController.dispose();
    metricController.dispose();
    audienceController.dispose();
    if (input == null) return;
    try {
      final response = await http
          .post(
            Uri.parse(_base + '/v1/launch/experiments'),
            headers: _headers,
            body: jsonEncode(input),
          )
          .timeout(const Duration(seconds: 18));
      if (response.statusCode != 201) throw Exception('تعذر حفظ تجربة النمو');
      await _loadGrowthExperiments();
    } catch (error) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
              content: Text(error.toString().replaceFirst('Exception: ', ''))),
        );
      }
    }
  }

  Future<void> _convertGrowthFeedbackToTask(String feedbackId) async {
    try {
      final response = await http
          .post(
            Uri.parse(_base + '/v1/launch/feedback/convert-task'),
            headers: _headers,
            body: jsonEncode({'feedbackId': feedbackId}),
          )
          .timeout(const Duration(seconds: 18));
      if (response.statusCode != 200)
        throw Exception('تعذر تحويل الملاحظة إلى مهمة');
      await _loadGrowthFeedback();
      await _load();
    } catch (error) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
              content: Text(error.toString().replaceFirst('Exception: ', ''))),
        );
      }
    }
  }

  Widget _growthMetricsView() => ListView(
        padding: const EdgeInsets.fromLTRB(16, 12, 16, 100),
        children: [
          Row(
            children: [
              IconButton(
                tooltip: 'العودة للرئيسية',
                onPressed: () => setState(() => _tab = 0),
                icon: const Icon(Icons.arrow_forward),
              ),
              const Expanded(
                child: Text(
                  'مؤشرات النمو',
                  style: TextStyle(fontSize: 22, fontWeight: FontWeight.w800),
                ),
              ),
              IconButton(
                tooltip: 'تحديث المؤشرات',
                onPressed: _growthMetricsLoading ? null : _loadGrowthMetrics,
                icon: const Icon(Icons.refresh),
              ),
            ],
          ),
          const Text(
            'تعرض هذه الصفحة مؤشرات الاستحواذ والتفعيل والتفاعل والاحتفاظ والإحالات والحملات. لا تُعرض أرقام تقديرية؛ كل قيمة تحتاج مصدرًا موثوقًا وتاريخ تحديث ونطاقًا واضحًا.',
            style: TextStyle(color: Colors.white70, height: 1.5),
          ),
          if (_token.isNotEmpty) ...[
            const SizedBox(height: 12),
            Wrap(
              spacing: 8,
              runSpacing: 8,
              children: [
                FilledButton.icon(
                  onPressed: _createGrowthFeedback,
                  icon: const Icon(Icons.feedback_outlined),
                  label: const Text('تسجيل ملاحظة'),
                ),
                OutlinedButton.icon(
                  onPressed: _createGrowthExperiment,
                  icon: const Icon(Icons.science_outlined),
                  label: const Text('إنشاء تجربة نمو'),
                ),
              ],
            ),
          ],
          if (_growthFeedbackError.isNotEmpty)
            _emptyState('تعذر تحميل الملاحظات', _growthFeedbackError),
          if (_growthFeedbackLoading) const LinearProgressIndicator(),
          if (_growthFeedback.isNotEmpty) ...[
            const SizedBox(height: 14),
            const Text('ملاحظات المستخدمين والتحسين',
                style: TextStyle(fontWeight: FontWeight.bold, fontSize: 16)),
          ],
          for (final item in _growthFeedback)
            Card(
              child: ListTile(
                title: Text((item['title'] ?? '').toString()),
                subtitle: Text(
                  '${item['category']} • ${item['status']}\n${item['details']}',
                  maxLines: 3,
                  overflow: TextOverflow.ellipsis,
                ),
                isThreeLine: true,
                trailing: item['status'] == 'converted_to_task'
                    ? const Icon(Icons.task_alt, color: _gold)
                    : IconButton(
                        tooltip: 'تحويل إلى مهمة',
                        onPressed: () => _convertGrowthFeedbackToTask(
                          (item['id'] ?? '').toString(),
                        ),
                        icon: const Icon(Icons.add_task),
                      ),
              ),
            ),
          if (_growthExperimentsError.isNotEmpty)
            _emptyState('تعذر تحميل التجارب', _growthExperimentsError),
          if (_growthExperimentsLoading) const LinearProgressIndicator(),
          if (_growthExperiments.isNotEmpty) ...[
            const SizedBox(height: 14),
            const Text('تجارب النمو المحفوظة كمسودات',
                style: TextStyle(fontWeight: FontWeight.bold, fontSize: 16)),
          ],
          for (final experiment in _growthExperiments)
            Card(
              child: ListTile(
                leading: const Icon(Icons.science_outlined, color: _blue),
                title: Text((experiment['title'] ?? '').toString()),
                subtitle: Text(
                  '${experiment['hypothesis']}\nمقياس النجاح: ${experiment['successMetric']}',
                  maxLines: 3,
                  overflow: TextOverflow.ellipsis,
                ),
                isThreeLine: true,
                trailing: const Text('مسودة'),
              ),
            ),
          if (_growthMetricsLoading) ...[
            const SizedBox(height: 12),
            const LinearProgressIndicator(),
          ],
          if (_growthMetricsError.isNotEmpty)
            _emptyState('المؤشرات غير متاحة', _growthMetricsError),
          if (_token.isEmpty)
            const Text(
              'سجّل الدخول بحساب المالك لعرض حالة مصادر المؤشرات.',
              style: TextStyle(color: Colors.white60, fontSize: 12),
            ),
          for (final metric in _growthMetrics)
            Card(
              child: ListTile(
                leading: const Icon(Icons.query_stats, color: _blue),
                title: Text(metric.label,
                    style: const TextStyle(fontWeight: FontWeight.bold)),
                subtitle: Text(
                  'القيمة: غير متاحة حتى ربط المصدر الموثوق\n'
                  'المصدر: ${metric.sourceId} (${metric.sourceStatus}) • الفترة: ${metric.periodKey}\n'
                  'النطاق: ${metric.scope} • الثقة: ${metric.confidence}\n'
                  'آخر تحديث: ${metric.observedAt ?? 'لا توجد بيانات بعد'}',
                  style: const TextStyle(height: 1.5, fontSize: 12),
                ),
                isThreeLine: true,
                trailing: const Icon(Icons.info_outline, color: Colors.white54),
              ),
            ),
          const SizedBox(height: 8),
          const Text(
            'سبب عدم توفر الأرقام حاليًا: لم يتم ربط مصدر تحليلات BARQ موثوق بعد. لن تُستخدم بيانات تجريبية أو أرقام مصطنعة.',
            style: TextStyle(color: Colors.white60, fontSize: 12, height: 1.5),
          ),
        ],
      );

  Future<void> _loadCampaignDrafts() async {
    final requestVersion = ++_campaignDraftsRequestVersion;
    if (_token.isEmpty) {
      if (!mounted) return;
      setState(() {
        _campaignDrafts = [];
        _campaignDraftsLoading = false;
        _campaignDraftsError = 'سجّل الدخول بحساب المالك لعرض مسودات التسويق';
      });
      return;
    }
    setState(() {
      _campaignDraftsLoading = true;
      _campaignDraftsError = '';
    });
    try {
      final data = await _getJson('/v1/launch/campaign-drafts');
      if (!mounted || requestVersion != _campaignDraftsRequestVersion) return;
      final rawDrafts = data['drafts'] as List? ?? const [];
      setState(() {
        _campaignDrafts = rawDrafts
            .whereType<Map>()
            .map((item) => CampaignDraft.fromJson(
                  Map<String, dynamic>.from(item),
                ))
            .toList(growable: false);
      });
    } catch (error) {
      if (!mounted || requestVersion != _campaignDraftsRequestVersion) return;
      setState(() => _campaignDraftsError =
          error.toString().replaceFirst('Exception: ', ''));
    } finally {
      if (mounted && requestVersion == _campaignDraftsRequestVersion) {
        setState(() => _campaignDraftsLoading = false);
      }
    }
  }

  Future<void> _createCampaignDraft() async {
    if (_token.isEmpty) return;
    final titleController = TextEditingController();
    final contentController = TextEditingController();
    var language = 'ar';
    var channel = 'social';
    final draftInput = await showDialog<Map<String, String>>(
      context: context,
      builder: (dialogContext) => StatefulBuilder(
        builder: (dialogContext, setDialogState) => AlertDialog(
          title: const Text('مسودة تسويقية جديدة'),
          content: SingleChildScrollView(
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                TextField(
                  controller: titleController,
                  maxLength: 160,
                  decoration: const InputDecoration(labelText: 'عنوان المسودة'),
                ),
                const SizedBox(height: 8),
                DropdownButtonFormField<String>(
                  initialValue: language,
                  decoration: const InputDecoration(labelText: 'اللغة'),
                  items: const [
                    DropdownMenuItem(value: 'ar', child: Text('العربية')),
                    DropdownMenuItem(value: 'en', child: Text('English')),
                  ],
                  onChanged: (value) {
                    if (value != null) setDialogState(() => language = value);
                  },
                ),
                const SizedBox(height: 8),
                DropdownButtonFormField<String>(
                  initialValue: channel,
                  decoration:
                      const InputDecoration(labelText: 'القناة المقترحة'),
                  items: const [
                    DropdownMenuItem(
                        value: 'social', child: Text('منصات التواصل')),
                    DropdownMenuItem(
                        value: 'store_listing', child: Text('وصف المتجر')),
                    DropdownMenuItem(
                        value: 'community', child: Text('المجتمع')),
                    DropdownMenuItem(
                        value: 'press', child: Text('بيان إعلامي')),
                    DropdownMenuItem(
                        value: 'in_app', child: Text('داخل التطبيق')),
                    DropdownMenuItem(value: 'other', child: Text('أخرى')),
                  ],
                  onChanged: (value) {
                    if (value != null) setDialogState(() => channel = value);
                  },
                ),
                const SizedBox(height: 8),
                TextField(
                  controller: contentController,
                  maxLength: 12000,
                  maxLines: 6,
                  decoration: const InputDecoration(
                    labelText: 'محتوى المسودة',
                    alignLabelWithHint: true,
                  ),
                ),
              ],
            ),
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.pop(dialogContext),
              child: const Text('إلغاء'),
            ),
            FilledButton(
              onPressed: () {
                if (titleController.text.trim().isEmpty ||
                    contentController.text.trim().isEmpty) {
                  ScaffoldMessenger.of(dialogContext).showSnackBar(
                    const SnackBar(
                        content: Text('أدخل العنوان والمحتوى أولًا')),
                  );
                  return;
                }
                Navigator.pop(dialogContext, {
                  'title': titleController.text.trim(),
                  'content': contentController.text.trim(),
                  'language': language,
                  'channel': channel,
                });
              },
              child: const Text('حفظ كمسودة'),
            ),
          ],
        ),
      ),
    );
    titleController.dispose();
    contentController.dispose();
    if (draftInput == null) return;
    try {
      final response = await http
          .post(
            Uri.parse(_base + '/v1/launch/campaign-drafts'),
            headers: _headers,
            body: jsonEncode(draftInput),
          )
          .timeout(const Duration(seconds: 18));
      if (response.statusCode != 201) {
        throw Exception('تعذر حفظ المسودة؛ تحقق من تطبيق تحديث قاعدة البيانات');
      }
      final data = Map<String, dynamic>.from(jsonDecode(response.body) as Map);
      final draft = CampaignDraft.fromJson(
        Map<String, dynamic>.from(data['draft'] as Map),
      );
      if (!mounted) return;
      setState(() => _campaignDrafts = [draft, ..._campaignDrafts]);
    } catch (error) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
              content: Text(error.toString().replaceFirst('Exception: ', ''))),
        );
      }
    }
  }

  Widget _campaignDraftsView() => ListView(
        padding: const EdgeInsets.fromLTRB(16, 12, 16, 100),
        children: [
          Row(
            children: [
              IconButton(
                tooltip: 'العودة للرئيسية',
                onPressed: () => setState(() => _tab = 0),
                icon: const Icon(Icons.arrow_forward),
              ),
              const Expanded(
                child: Text(
                  'مسودات التسويق',
                  style: TextStyle(fontSize: 22, fontWeight: FontWeight.w800),
                ),
              ),
              IconButton(
                tooltip: 'تحديث المسودات',
                onPressed: _campaignDraftsLoading ? null : _loadCampaignDrafts,
                icon: const Icon(Icons.refresh),
              ),
            ],
          ),
          const Text(
            'مساحة خاصة لإعداد محتوى BARQ بالعربية والإنجليزية. كل العناصر مسودات فقط ولا يوجد نشر أو إرسال خارجي.',
            style: TextStyle(color: Colors.white70, height: 1.5),
          ),
          if (_campaignDraftsLoading) ...[
            const SizedBox(height: 12),
            const LinearProgressIndicator(),
          ],
          if (_campaignDraftsError.isNotEmpty) ...[
            const SizedBox(height: 10),
            _emptyState('تعذر تحميل المسودات', _campaignDraftsError),
            if (_token.isNotEmpty)
              TextButton(
                onPressed: _loadCampaignDrafts,
                child: const Text('إعادة المحاولة'),
              ),
          ],
          if (_token.isEmpty) ...[
            const SizedBox(height: 8),
            const Text(
              'سجّل الدخول بحساب المالك لعرض المسودات المحفوظة ومزامنتها.',
              style: TextStyle(color: Colors.white60, fontSize: 12),
            ),
          ],
          if (_token.isNotEmpty)
            Padding(
              padding: const EdgeInsets.symmetric(vertical: 12),
              child: FilledButton.icon(
                onPressed: _createCampaignDraft,
                icon: const Icon(Icons.add),
                label: const Text('إنشاء مسودة'),
              ),
            ),
          if (_token.isNotEmpty &&
              !_campaignDraftsLoading &&
              _campaignDrafts.isEmpty &&
              _campaignDraftsError.isEmpty)
            _emptyState(
                'لا توجد مسودات', 'أنشئ أول مسودة تسويقية واحفظها للمراجعة.'),
          ..._campaignDrafts.map((draft) => Card(
                child: Padding(
                  padding: const EdgeInsets.all(14),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Row(
                        children: [
                          Expanded(
                            child: Text(draft.title,
                                style: const TextStyle(
                                    fontWeight: FontWeight.bold)),
                          ),
                          const Text('مسودة',
                              style: TextStyle(color: _gold, fontSize: 11)),
                        ],
                      ),
                      const SizedBox(height: 6),
                      Text(
                        (draft.language == 'ar' ? 'العربية' : 'English') +
                            ' • ' +
                            draft.channel,
                        style: const TextStyle(
                            color: Colors.white54, fontSize: 11),
                      ),
                      const SizedBox(height: 10),
                      SelectableText(draft.content),
                    ],
                  ),
                ),
              )),
          const SizedBox(height: 12),
          const Text(
            'لا تتوفر في هذه المرحلة أزرار نشر أو إرسال أو حملات مدفوعة. يلزم اعتماد مستقل للمحتوى والجمهور والقناة قبل أي تواصل خارجي.',
            style: TextStyle(color: Colors.white60, fontSize: 12, height: 1.5),
          ),
        ],
      );

  Widget _launchReadinessView() {
    final items = _launchReadinessItems;
    final verified = items
        .where((item) => item.status == LaunchReadinessStatus.verified)
        .length;
    final blocked = items
        .where((item) => item.status == LaunchReadinessStatus.blocked)
        .length;
    Color statusColor(LaunchReadinessStatus status) {
      switch (status) {
        case LaunchReadinessStatus.verified:
          return const Color(0xFF55C99A);
        case LaunchReadinessStatus.blocked:
          return const Color(0xFFFF9B72);
        case LaunchReadinessStatus.ownerApprovalRequired:
          return _gold;
        case LaunchReadinessStatus.inProgress:
          return _blue;
        case LaunchReadinessStatus.notStarted:
          return Colors.white54;
      }
    }

    return ListView(
      padding: const EdgeInsets.fromLTRB(16, 12, 16, 100),
      children: [
        Row(
          children: [
            IconButton(
              tooltip: 'العودة للرئيسية',
              onPressed: () => setState(() => _tab = 0),
              icon: const Icon(Icons.arrow_forward),
            ),
            const Expanded(
              child: Text(
                'جاهزية الإطلاق',
                style: TextStyle(fontSize: 22, fontWeight: FontWeight.w800),
              ),
            ),
            IconButton(
              tooltip: 'تحديث القائمة',
              onPressed: _launchReadinessLoading ? null : _loadLaunchReadiness,
              icon: const Icon(Icons.refresh),
            ),
          ],
        ),
        const SizedBox(height: 6),
        const Text(
          'قائمة متابعة داخل BARQ Admin. الحالات تعكس الأدلة المسجلة فقط؛ لا تعني أن التطبيق جاهز للنشر.',
          style: TextStyle(color: Colors.white70, height: 1.5),
        ),
        if (_launchReadinessLoading) ...[
          const SizedBox(height: 12),
          const LinearProgressIndicator(),
        ],
        if (_launchReadinessError.isNotEmpty) ...[
          const SizedBox(height: 10),
          _emptyState('تعذر مزامنة لوحة الإطلاق', _launchReadinessError),
          if (_token.isNotEmpty)
            TextButton(
              onPressed: _loadLaunchReadiness,
              child: const Text('إعادة المحاولة'),
            ),
        ],
        if (_token.isEmpty) ...[
          const SizedBox(height: 8),
          const Text(
            'المعروض نسخة مرجعية للقراءة فقط. سجّل الدخول لمزامنة القائمة وحفظ تقدمها بين الأجهزة.',
            style: TextStyle(color: Colors.white60, fontSize: 12),
          ),
        ],
        if (_token.isNotEmpty && !_launchReadinessLoading && items.isEmpty) ...[
          const SizedBox(height: 14),
          _emptyState(
            'لم تُهيأ لوحة الإطلاق بعد',
            'أنشئ البنود الافتراضية مرة واحدة لحفظها ضمن مساحة عمل المالك.',
          ),
          FilledButton.icon(
            onPressed: _initializeLaunchReadiness,
            icon: const Icon(Icons.playlist_add_check),
            label: const Text('تهيئة لوحة الإطلاق'),
          ),
        ],
        if (items.isNotEmpty) ...[
          const SizedBox(height: 14),
          Row(
            children: [
              Expanded(
                child: _metricCard(
                  'تم التحقق',
                  verified.toString() + ' / ' + items.length.toString(),
                  Icons.verified_outlined,
                  const Color(0xFF55C99A),
                ),
              ),
              const SizedBox(width: 10),
              Expanded(
                child: _metricCard(
                  'عوائق مفتوحة',
                  blocked.toString(),
                  Icons.warning_amber_outlined,
                  _gold,
                ),
              ),
            ],
          ),
          const SizedBox(height: 12),
          ...items.map((item) => Card(
                child: Padding(
                  padding: const EdgeInsets.all(14),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Row(
                        children: [
                          Expanded(
                            child: Text(
                              item.title,
                              style:
                                  const TextStyle(fontWeight: FontWeight.bold),
                            ),
                          ),
                          const SizedBox(width: 8),
                          Container(
                            padding: const EdgeInsets.symmetric(
                              horizontal: 9,
                              vertical: 5,
                            ),
                            decoration: BoxDecoration(
                              color: statusColor(item.status)
                                  .withValues(alpha: .14),
                              borderRadius: BorderRadius.circular(20),
                            ),
                            child: Text(
                              item.status.label,
                              style: TextStyle(
                                color: statusColor(item.status),
                                fontSize: 11,
                                fontWeight: FontWeight.w700,
                              ),
                            ),
                          ),
                        ],
                      ),
                      const SizedBox(height: 8),
                      Text(item.description,
                          style: const TextStyle(color: Colors.white70)),
                      if (item.evidence.isNotEmpty) ...[
                        const SizedBox(height: 8),
                        Text(
                          'الدليل / العائق: ' + item.evidence,
                          style: const TextStyle(
                            color: Colors.white60,
                            fontSize: 12,
                            height: 1.4,
                          ),
                        ),
                      ],
                      if (_token.isNotEmpty &&
                          item.id != 'release_approval') ...[
                        const SizedBox(height: 8),
                        Align(
                          alignment: Alignment.centerLeft,
                          child: TextButton.icon(
                            onPressed: _launchReadinessLoading
                                ? null
                                : () => _editLaunchReadiness(item),
                            icon: const Icon(Icons.edit_outlined, size: 16),
                            label: const Text('تحديث البند'),
                          ),
                        ),
                      ],
                      if (item.id == 'release_approval')
                        const Padding(
                          padding: EdgeInsets.only(top: 8),
                          child: Text(
                            'هذا البند محمي: لا يمكن اعتماده من لوحة المتابعة.',
                            style:
                                TextStyle(color: Colors.white60, fontSize: 11),
                          ),
                        ),
                    ],
                  ),
                ),
              )),
        ],
        const SizedBox(height: 12),
        const Text(
          'حدود الإصدار: لا يتم إنشاء APK أو دمج PR أو النشر أو إطلاق حملة عامة من هذه الشاشة. كل إجراء يحتاج موافقة مستقلة ومحددة من المالك.',
          style: TextStyle(color: Colors.white60, fontSize: 12, height: 1.5),
        ),
      ],
    );
  }

  Widget _dashboard() {
    final pending = _approvals.where((item) => item.status == 'pending').length;
    final active = _tasks
        .where(
          (task) => [
            'queued',
            'running',
            'paused',
            'needs_approval',
          ].contains(task.status),
        )
        .length;
    return ListView(
      padding: const EdgeInsets.fromLTRB(16, 12, 16, 100),
      children: [
        if (!_online && _cacheSavedAt != null)
          Card(
            child: ListTile(
              leading:
                  const Icon(Icons.cloud_off_outlined, color: Colors.orange),
              title: const Text('تعرض نسخة محفوظة — البيانات قديمة'),
              subtitle: Text(
                  'آخر مزامنة ناجحة: ${_cacheSavedAt!} بالتوقيت العالمي. ستُحدّث البيانات عند عودة الاتصال.'),
            ),
          ),
        if (_token.isEmpty) _signInCard(),
        _workspaceCard(),
        const SizedBox(height: 8),
        Card(
          child: ListTile(
            leading: const CircleAvatar(
              backgroundColor: Color(0x33E8B95B),
              child: Icon(Icons.campaign_outlined, color: _gold),
            ),
            title: const Text('مسودات التسويق',
                style: TextStyle(fontWeight: FontWeight.bold)),
            subtitle: const Text('كتابة محتوى عربي وإنجليزي دون نشر تلقائي'),
            trailing: const Icon(Icons.chevron_left),
            onTap: () {
              setState(() => _tab = 8);
              _loadCampaignDrafts();
            },
          ),
        ),
        const SizedBox(height: 12),
        Card(
          child: ListTile(
            leading: const CircleAvatar(
              backgroundColor: Color(0x332785FF),
              child: Icon(Icons.query_stats, color: _blue),
            ),
            title: const Text('مؤشرات النمو',
                style: TextStyle(fontWeight: FontWeight.bold)),
            subtitle: const Text('مصادر البيانات والقيم الموثوقة دون تقديرات'),
            trailing: const Icon(Icons.chevron_left),
            onTap: () {
              setState(() => _tab = 9);
              _loadGrowthMetrics();
            },
          ),
        ),
        Card(
          child: ListTile(
            leading: const CircleAvatar(
              backgroundColor: Color(0x332785FF),
              child: Icon(Icons.rocket_launch_outlined, color: _blue),
            ),
            title: const Text('جاهزية الإطلاق',
                style: TextStyle(fontWeight: FontWeight.bold)),
            subtitle: const Text('قائمة تحقق وأدلة الإطلاق والنمو'),
            trailing: const Icon(Icons.chevron_left),
            onTap: () {
              setState(() => _tab = 7);
              _loadLaunchReadiness();
            },
          ),
        ),
        Card(
          child: ListTile(
            leading: const CircleAvatar(
              backgroundColor: Color(0x332785FF),
              child: Icon(Icons.psychology_alt_outlined, color: _blue),
            ),
            title: const Text('تشخيص BARQ Brain',
                style: TextStyle(fontWeight: FontWeight.bold)),
            subtitle:
                const Text('تحليل الحوادث بأدلة موثوقة وخطة إصلاح معزولة'),
            trailing: const Icon(Icons.chevron_left),
            onTap: () {
              setState(() => _tab = 10);
              _loadBrainDiagnoses();
            },
          ),
        ),
        Card(
          child: ListTile(
            leading: const CircleAvatar(
              backgroundColor: Color(0x332785FF),
              child: Icon(Icons.schedule_outlined, color: _blue),
            ),
            title: const Text('جدولة المراقبة والمزامنة',
                style: TextStyle(fontWeight: FontWeight.bold)),
            subtitle: const Text(
                'فحوص سحابية اختيارية ونسخ محفوظة عند انقطاع الاتصال'),
            trailing: const Icon(Icons.chevron_left),
            onTap: () {
              setState(() => _tab = 11);
              _loadPlatformSchedule();
            },
          ),
        ),
        if (_token.isNotEmpty) _activationCodeCard(),
        const SizedBox(height: 14),
        Row(
          children: [
            Expanded(
              child: _metricCard(
                'المهام النشطة',
                active.toString(),
                Icons.bolt,
                _blue,
              ),
            ),
            const SizedBox(width: 10),
            Expanded(
              child: _metricCard(
                'بانتظار موافقتك',
                pending.toString(),
                Icons.shield_outlined,
                _gold,
              ),
            ),
          ],
        ),
        const SizedBox(height: 18),
        const Text(
          'BARQ Brain',
          style: TextStyle(fontSize: 18, fontWeight: FontWeight.bold),
        ),
        const SizedBox(height: 8),
        Card(
          child: Padding(
            padding: const EdgeInsets.all(18),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                const Row(
                  children: [
                    CircleAvatar(
                      backgroundColor: Color(0x332785FF),
                      child: Icon(Icons.auto_awesome, color: _blue),
                    ),
                    SizedBox(width: 10),
                    Expanded(
                      child: Text(
                        'المساعد والحارس — BARQ Brain',
                        style: TextStyle(fontWeight: FontWeight.bold),
                      ),
                    ),
                    Icon(Icons.cloud_done_outlined, color: _gold),
                  ],
                ),
                const SizedBox(height: 12),
                const Text(
                  'أرسل له مهمة لبناء برق معك، أو اطلب تحليلًا وخطة. يجري ربط معرفته بمصادر المشروع وإصداراتها؛ لا يدّعي معرفة ملف لم تتم فهرسته أو التحقق منه. التنفيذ المستمر يحتاج تهيئة خادم Preview.',
                ),
                const SizedBox(height: 10),
                Container(
                  padding: const EdgeInsets.all(12),
                  decoration: BoxDecoration(
                    color: const Color(0x1A2785FF),
                    borderRadius: BorderRadius.circular(12),
                    border: Border.all(color: _blue.withValues(alpha: .25)),
                  ),
                  child: const Text(
                    'نطاق العمل الحالي: المرحلة السادسة لإدارة منصة برق، وتشمل صفحة المستخدمين والمجموعات، مع جميع اختبارات ومعايير المعرفة المتبقية من المرحلة الخامسة. BARQ Brain هو المساعد والحارس نفسه، بهوية واحدة؛ يعمل على فهم المشروعين وفهرسة المتطلبات والقرارات والبنية والكود والواجهات والاختبارات، ويُظهر المصادر وما لم تتم تغطيته بعد. BARQ هو المنتج، وSPARK ميزة القصص فقط، وBARQ Admin تطبيق الإدارة المستقل. لا دمج أو نشر أو تغيير إنتاج أو إجراء تدميري دون موافقة محددة. يعتمد دخول المالك على Google OIDC مع PKCE والتحقق من الهوية والجلسة على الخادم.',
                    style: TextStyle(
                      fontSize: 12,
                      height: 1.5,
                      color: Colors.white70,
                    ),
                  ),
                ),
                const SizedBox(height: 12),
                FilledButton.icon(
                  onPressed: _showBrainChat,
                  icon: const Icon(Icons.chat_bubble_outline),
                  label: const Text('تحدث مع BARQ Brain'),
                ),
                const SizedBox(height: 8),
                OutlinedButton.icon(
                  onPressed: () => _showCreateTask(assistant: true),
                  icon: const Icon(Icons.add),
                  label: const Text('إرسال مهمة للمساعد'),
                ),
                const SizedBox(height: 8),
                OutlinedButton.icon(
                  onPressed: _showVisionAnalysis,
                  icon: const Icon(Icons.image_search_outlined),
                  label: const Text('أرسل صورة لتحليلها'),
                ),
                const SizedBox(height: 8),
                OutlinedButton.icon(
                  onPressed: _showImageGeneration,
                  icon: const Icon(Icons.auto_awesome),
                  label: const Text('اطلب من المساعد إنشاء صورة'),
                ),
              ],
            ),
          ),
        ),
        const SizedBox(height: 18),
        Row(
          mainAxisAlignment: MainAxisAlignment.spaceBetween,
          children: [
            const Text(
              'آخر المهام',
              style: TextStyle(fontSize: 17, fontWeight: FontWeight.bold),
            ),
            TextButton(
              onPressed: () => setState(() => _tab = 1),
              child: const Text('عرض الكل'),
            ),
          ],
        ),
        if (_tasks.isEmpty)
          _emptyState('لا توجد مهام بعد', 'ابدأ بإرسال أول مهمة إلى BARQ Brain')
        else
          ..._tasks.take(3).map(_taskTile),
      ],
    );
  }

  Widget _signInCard() => Card(
        child: Padding(
          padding: const EdgeInsets.all(18),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              const Icon(Icons.verified_user_outlined, color: _gold, size: 34),
              const SizedBox(height: 10),
              const Text(
                'تسجيل دخول مالك BARQ Admin',
                textAlign: TextAlign.center,
                style: TextStyle(fontSize: 17, fontWeight: FontWeight.bold),
              ),
              const SizedBox(height: 7),
              const Text(
                'استخدم حساب Google المعتمد للمالك. سيُفتح تسجيل الدخول الآمن عبر المتصفح مع PKCE.',
                textAlign: TextAlign.center,
                style: TextStyle(color: Colors.white70, height: 1.4),
              ),
              const SizedBox(height: 14),
              FilledButton.icon(
                onPressed: _apiBase.isEmpty ? _showSettings : _loginWithGoogle,
                icon: const Icon(Icons.login),
                label: Text(
                  _apiBase.isEmpty
                      ? 'إعداد عنوان الخادم'
                      : 'المتابعة باستخدام Google',
                ),
              ),
              TextButton.icon(
                  onPressed:
                      _apiBase.isEmpty ? _showSettings : _showActivationEntry,
                  icon: const Icon(Icons.key_outlined),
                  label: const Text('تفعيل برمز من الهاتف الأساسي')),
            ],
          ),
        ),
      );

  Future<void> _showDevices() async {
    try {
      final data = await _getJson('/v1/devices');
      final devices = (data['devices'] as List? ?? [])
          .whereType<Map>()
          .map((item) => Map<String, dynamic>.from(item))
          .toList();
      if (!mounted) return;
      await showDialog<void>(
        context: context,
        builder: (dialogContext) => AlertDialog(
          title: const Text('أجهزة المالك والجلسات'),
          content: SizedBox(
            width: double.maxFinite,
            child: devices.isEmpty
                ? const Text('لا توجد أجهزة مسجلة')
                : ListView(
                    shrinkWrap: true,
                    children: devices
                        .map(
                          (device) => ListTile(
                            contentPadding: EdgeInsets.zero,
                            leading: const Icon(Icons.phone_android),
                            title: Text(
                              (device['device_name'] ?? 'جهاز').toString(),
                            ),
                            subtitle: Text(
                              (device['platform'] ?? '').toString() +
                                  ' • آخر نشاط: ' +
                                  (device['last_seen_at'] ?? '-').toString() +
                                  ((device['revoked_at'] == null)
                                      ? ''
                                      : ' • ملغى'),
                            ),
                            trailing: device['revoked_at'] == null
                                ? IconButton(
                                    tooltip: 'إبطال هذا الجهاز',
                                    icon: const Icon(
                                      Icons.block,
                                      color: Colors.redAccent,
                                    ),
                                    onPressed: () async {
                                      final id =
                                          (device['id'] ?? '').toString();
                                      final response = await http
                                          .delete(
                                            Uri.parse(
                                              _base + '/v1/devices/' + id,
                                            ),
                                            headers: _headers,
                                          )
                                          .timeout(const Duration(seconds: 15));
                                      if (response.statusCode == 200 &&
                                          dialogContext.mounted) {
                                        Navigator.pop(dialogContext);
                                        await _load();
                                      }
                                    },
                                  )
                                : const Icon(
                                    Icons.check_circle_outline,
                                    color: Colors.white38,
                                  ),
                          ),
                        )
                        .toList(),
                  ),
          ),
          actions: [
            TextButton(
              onPressed: () async {
                final response = await http
                    .post(
                      Uri.parse(_base + '/v1/devices/revoke-all'),
                      headers: _headers,
                    )
                    .timeout(const Duration(seconds: 15));
                if (dialogContext.mounted) Navigator.pop(dialogContext);
                if (response.statusCode == 200) await _logout();
              },
              child: const Text('إبطال جميع الأجهزة'),
            ),
            TextButton(
              onPressed: () => Navigator.pop(dialogContext),
              child: const Text('إغلاق'),
            ),
          ],
        ),
      );
    } catch (error) {
      if (mounted)
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text('تعذر تحميل الأجهزة: ' + error.toString())),
        );
    }
  }

  Widget _workspaceCard() {
    final project = (_workspace['current_project'] ?? 'BARQ').toString();
    final phase =
        (_workspace['current_phase'] ?? 'لم تُحدد المرحلة').toString();
    return Container(
      padding: const EdgeInsets.all(20),
      decoration: BoxDecoration(
        borderRadius: BorderRadius.circular(24),
        gradient: const LinearGradient(
          begin: Alignment.topRight,
          end: Alignment.bottomLeft,
          colors: [Color(0xFF174C91), Color(0xFF15243E), Color(0xFF151E31)],
        ),
        border: Border.all(color: Colors.white.withValues(alpha: .08)),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              const Icon(Icons.bolt, color: _gold, size: 28),
              const SizedBox(width: 8),
              const Text(
                'مساحة عمل المالك',
                style: TextStyle(fontWeight: FontWeight.w700),
              ),
              const Spacer(),
              Icon(
                _online ? Icons.cloud_done : Icons.cloud_off,
                color: _online ? const Color(0xFF6DD6A4) : Colors.white60,
              ),
            ],
          ),
          const SizedBox(height: 20),
          Text(
            project,
            style: const TextStyle(fontSize: 28, fontWeight: FontWeight.w800),
          ),
          const SizedBox(height: 4),
          Text(
            'آخر موضع محفوظ: ' + phase,
            style: const TextStyle(color: Colors.white70),
          ),
          const SizedBox(height: 14),
          const Text(
            'حالة المزامنة',
            style: TextStyle(color: Colors.white60, fontSize: 12),
          ),
          const SizedBox(height: 3),
          Text(
            _online
                ? 'متصل — الخادم هو المرجع الأساسي'
                : 'عرض آخر نسخة محفوظة على هذا الهاتف',
            style: const TextStyle(fontWeight: FontWeight.w600),
          ),
        ],
      ),
    );
  }

  Widget _metricCard(String label, String value, IconData icon, Color color) =>
      Card(
        child: Padding(
          padding: const EdgeInsets.all(16),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Icon(icon, color: color),
              const SizedBox(height: 12),
              Text(
                value,
                style: const TextStyle(
                  fontSize: 26,
                  fontWeight: FontWeight.w800,
                ),
              ),
              Text(
                label,
                style: const TextStyle(color: Colors.white70, fontSize: 12),
              ),
            ],
          ),
        ),
      );

  Widget _tasksView() => ListView(
        padding: const EdgeInsets.fromLTRB(16, 12, 16, 100),
        children: [
          const Text(
            'سجل المهام ونقاط التقدم',
            style: TextStyle(fontSize: 19, fontWeight: FontWeight.bold),
          ),
          const SizedBox(height: 6),
          const Text(
            'المهام التي وصلت إلى الخادم يمكن استعادتها من أي جهاز بعد تسجيل الدخول.',
            style: TextStyle(color: Colors.white60),
          ),
          const SizedBox(height: 14),
          if (_tasks.isEmpty)
            _emptyState(
              'قائمة المهام فارغة',
              'أضف مهمة جديدة أو أرسل طلبًا إلى BARQ Brain',
            )
          else
            ..._tasks.map(_taskTile),
        ],
      );

  Widget _taskTile(AdminTask task) {
    final local = task.status == 'draft_offline';
    final statusColor = local
        ? _gold
        : switch (task.status) {
            'completed' => const Color(0xFF6DD6A4),
            'failed' => const Color(0xFFFF8585),
            'needs_approval' => _gold,
            'running' => _blue,
            _ => Colors.white60,
          };
    return Card(
      margin: const EdgeInsets.only(bottom: 10),
      child: Padding(
        padding: const EdgeInsets.all(15),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                Expanded(
                  child: Text(
                    task.title,
                    style: const TextStyle(fontWeight: FontWeight.bold),
                  ),
                ),
                Container(
                  padding: const EdgeInsets.symmetric(
                    horizontal: 9,
                    vertical: 5,
                  ),
                  decoration: BoxDecoration(
                    color: statusColor.withValues(alpha: .14),
                    borderRadius: BorderRadius.circular(20),
                  ),
                  child: Text(
                    local ? 'محلي' : task.status,
                    style: TextStyle(color: statusColor, fontSize: 11),
                  ),
                ),
              ],
            ),
            if (task.description.isNotEmpty) ...[
              const SizedBox(height: 8),
              Text(
                task.description,
                maxLines: 2,
                overflow: TextOverflow.ellipsis,
                style: const TextStyle(color: Colors.white70, fontSize: 13),
              ),
            ],
            if (task.nextAction.isNotEmpty) ...[
              const SizedBox(height: 9),
              Text(
                'التالي: ' + task.nextAction,
                style: const TextStyle(color: _gold, fontSize: 12),
              ),
            ],
            if (!local && task.checkpointVersion > 0) ...[
              const SizedBox(height: 5),
              Text(
                'نقطة التقدم ' + task.checkpointVersion.toString(),
                style: const TextStyle(color: Colors.white54, fontSize: 11),
              ),
            ],
          ],
        ),
      ),
    );
  }

  Widget _approvalsView() => ListView(
        padding: const EdgeInsets.fromLTRB(16, 12, 16, 100),
        children: [
          const Text(
            'موافقات المالك',
            style: TextStyle(fontSize: 19, fontWeight: FontWeight.bold),
          ),
          const SizedBox(height: 6),
          const Text(
            'لا ينشر المساعد ولا ينفق ولا يغيّر الإنتاج دون قرار واضح منك.',
            style: TextStyle(color: Colors.white60),
          ),
          const SizedBox(height: 14),
          if (_approvals.isEmpty)
            _emptyState(
              'لا توجد طلبات موافقة',
              'ستظهر هنا الإجراءات الحساسة قبل تنفيذها',
            )
          else
            ..._approvals.map(
              (approval) => Card(
                margin: const EdgeInsets.only(bottom: 12),
                child: Padding(
                  padding: const EdgeInsets.all(16),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Row(
                        children: [
                          Expanded(
                            child: Text(
                              approval.actionType,
                              style:
                                  const TextStyle(fontWeight: FontWeight.bold),
                            ),
                          ),
                          Text(
                            approval.status,
                            style: TextStyle(
                              color: approval.status == 'pending'
                                  ? _gold
                                  : Colors.white60,
                            ),
                          ),
                        ],
                      ),
                      const SizedBox(height: 10),
                      Text((approval.preview['summary'] ?? '').toString()),
                      const SizedBox(height: 5),
                      Text(
                        'الهدف: ' +
                            (approval.preview['target'] ?? '').toString(),
                        style: const TextStyle(
                            color: Colors.white60, fontSize: 12),
                      ),
                      Text(
                        'البيئة: ' +
                            (approval.preview['environment'] ?? '').toString(),
                        style: const TextStyle(
                            color: Colors.white60, fontSize: 12),
                      ),
                      if (approval.status == 'pending') ...[
                        const SizedBox(height: 12),
                        Row(
                          children: [
                            Expanded(
                              child: OutlinedButton(
                                onPressed: () =>
                                    _decideApproval(approval.id, 'rejected'),
                                child: const Text('رفض'),
                              ),
                            ),
                            const SizedBox(width: 10),
                            Expanded(
                              child: FilledButton(
                                onPressed: () =>
                                    _decideApproval(approval.id, 'approved'),
                                child: const Text('موافقة'),
                              ),
                            ),
                          ],
                        ),
                      ],
                    ],
                  ),
                ),
              ),
            ),
        ],
      );

  Future<void> _loadBrainDiagnoses() async {
    final requestVersion = ++_brainDiagnosesRequestVersion;
    if (_token.isEmpty) {
      if (!mounted) return;
      setState(() {
        _brainDiagnoses = [];
        _brainEvidenceIncidents = [];
        _brainDiagnosesLoading = false;
        _brainDiagnosesError =
            'سجّل الدخول بحساب المالك لعرض تشخيصات BARQ Brain';
      });
      return;
    }
    setState(() {
      _brainDiagnosesLoading = true;
      _brainDiagnosesError = '';
    });
    try {
      final results = await Future.wait([
        _getJson('/v1/brain/diagnoses?page=1&pageSize=25'),
        _getJson('/v1/platform/alerts?page=1&pageSize=25'),
      ]);
      if (!mounted || requestVersion != _brainDiagnosesRequestVersion) return;
      setState(() {
        _brainDiagnoses = (results[0]['diagnoses'] as List? ?? [])
            .whereType<Map>()
            .map((item) => Map<String, dynamic>.from(item))
            .toList(growable: false);
        _brainEvidenceIncidents = (results[1]['incidents'] as List? ?? [])
            .whereType<Map>()
            .map((item) => Map<String, dynamic>.from(item))
            .where((item) => item['status'] != 'resolved')
            .toList(growable: false);
      });
    } catch (error) {
      if (!mounted || requestVersion != _brainDiagnosesRequestVersion) return;
      setState(() => _brainDiagnosesError =
          error.toString().replaceFirst('Exception: ', ''));
    } finally {
      if (mounted && requestVersion == _brainDiagnosesRequestVersion) {
        setState(() => _brainDiagnosesLoading = false);
      }
    }
  }

  Future<void> _startBrainDiagnosis(Map<String, dynamic> incident) async {
    if (_token.isEmpty) return;
    final questionController = TextEditingController(
      text:
          'حلّل سبب هذا الحادث، وحدد الأدلة المتاحة وخطة إصلاح آمنة داخل فرع معزول.',
    );
    var projectKey = 'BARQ';
    final input = await showDialog<Map<String, String>>(
      context: context,
      builder: (dialogContext) => StatefulBuilder(
        builder: (dialogContext, updateDialog) => AlertDialog(
          title: const Text('تشخيص حادثة بواسطة BARQ Brain'),
          content: SingleChildScrollView(
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                DropdownButtonFormField<String>(
                  initialValue: projectKey,
                  decoration: const InputDecoration(labelText: 'المشروع'),
                  items: const [
                    DropdownMenuItem(value: 'BARQ', child: Text('BARQ')),
                    DropdownMenuItem(
                        value: 'BARQ Admin', child: Text('BARQ Admin')),
                  ],
                  onChanged: (value) {
                    if (value != null) updateDialog(() => projectKey = value);
                  },
                ),
                const SizedBox(height: 12),
                TextField(
                  controller: questionController,
                  minLines: 3,
                  maxLines: 5,
                  maxLength: 2000,
                  decoration: const InputDecoration(
                    labelText: 'ما الذي تريد تحليله؟',
                    helperText:
                        'لا تضع أرقام هواتف أو رسائل خاصة أو كلمات مرور.',
                    alignLabelWithHint: true,
                  ),
                ),
              ],
            ),
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.pop(dialogContext),
              child: const Text('إلغاء'),
            ),
            FilledButton(
              onPressed: () => Navigator.pop(dialogContext, {
                'projectKey': projectKey,
                'question': questionController.text.trim(),
              }),
              child: const Text('ابدأ التحليل'),
            ),
          ],
        ),
      ),
    );
    final question = input?['question'] ?? '';
    questionController.dispose();
    if (!mounted || input == null || question.isEmpty) return;

    setState(() {
      _brainDiagnosesLoading = true;
      _brainDiagnosesError = '';
    });
    try {
      Future<http.Response> submit() => http
          .post(
            Uri.parse(_base + '/v1/brain/diagnose'),
            headers: _headers,
            body: jsonEncode({
              'projectKey': input['projectKey'],
              'question': question,
              'evidence': [
                {'type': 'incident', 'id': incident['id'].toString()},
              ],
            }),
          )
          .timeout(const Duration(seconds: 60));
      var response = await submit();
      if (response.statusCode == 401 && await _refreshSession()) {
        response = await submit();
      }
      if (response.statusCode != 201) {
        throw Exception(
            'تعذر إنشاء التشخيص (' + response.statusCode.toString() + ')');
      }
      await _loadBrainDiagnoses();
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(
            content:
                Text('اكتمل التحليل وحُفظ التشخيص وخطة الإصلاح المقترحة.')),
      );
    } catch (error) {
      if (!mounted) return;
      setState(() => _brainDiagnosesError =
          error.toString().replaceFirst('Exception: ', ''));
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text(_brainDiagnosesError)),
      );
    } finally {
      if (mounted) setState(() => _brainDiagnosesLoading = false);
    }
  }

  Widget _brainDiagnosisView() => ListView(
        padding: const EdgeInsets.fromLTRB(16, 12, 16, 100),
        children: [
          const Text(
            'تشخيص BARQ Brain',
            style: TextStyle(fontSize: 21, fontWeight: FontWeight.w800),
          ),
          const SizedBox(height: 6),
          const Text(
            'يربط التحليل بالحوادث والأدلة التشغيلية فقط. لا يقرأ الرسائل أو الوسائط أو أرقام الهواتف، ولا ينفذ إصلاحًا على الإنتاج.',
            style: TextStyle(color: Colors.white60, fontSize: 12, height: 1.5),
          ),
          Row(
            children: [
              const Expanded(child: Text('التشخيصات وخطط الإصلاح')),
              IconButton(
                tooltip: 'تحديث التشخيصات',
                onPressed: _brainDiagnosesLoading ? null : _loadBrainDiagnoses,
                icon: const Icon(Icons.refresh),
              ),
            ],
          ),
          if (_brainDiagnosesLoading) const LinearProgressIndicator(),
          if (_brainDiagnosesError.isNotEmpty)
            _emptyState('تعذر تحميل تشخيصات BARQ Brain', _brainDiagnosesError),
          if (_token.isEmpty)
            _emptyState(
                'يلزم تسجيل الدخول', 'سجّل الدخول بحساب المالك لعرض التشخيصات'),
          if (_token.isNotEmpty) ...[
            const SizedBox(height: 8),
            const Text('الحوادث المتاحة للتحليل',
                style: TextStyle(fontWeight: FontWeight.bold, fontSize: 16)),
            if (_brainEvidenceIncidents.isEmpty && !_brainDiagnosesLoading)
              _emptyState('لا توجد حوادث مفتوحة',
                  'تظهر الحوادث هنا عند تسجيل دليل تشغيلي موثوق'),
            ..._brainEvidenceIncidents.map((incident) => Card(
                  margin: const EdgeInsets.only(bottom: 8),
                  child: Padding(
                    padding: const EdgeInsets.all(12),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Row(children: [
                          Expanded(
                            child: Text(
                              (incident['reason_code'] ?? 'حادث تشغيلي')
                                  .toString(),
                              style:
                                  const TextStyle(fontWeight: FontWeight.bold),
                            ),
                          ),
                          Text(
                            (incident['severity'] ?? 'unknown').toString(),
                            style: const TextStyle(color: _gold, fontSize: 12),
                          ),
                        ]),
                        const SizedBox(height: 5),
                        Text(
                          'المصدر: ${incident['source_id'] ?? '—'} • التكرار: ${incident['recurrence_count'] ?? 1}',
                          style: const TextStyle(
                              color: Colors.white60, fontSize: 11),
                        ),
                        Align(
                          alignment: AlignmentDirectional.centerEnd,
                          child: TextButton.icon(
                            onPressed: _brainDiagnosesLoading
                                ? null
                                : () => _startBrainDiagnosis(incident),
                            icon: const Icon(Icons.psychology_alt_outlined),
                            label: const Text('حلّل بالأدلة'),
                          ),
                        ),
                      ],
                    ),
                  ),
                )),
            const SizedBox(height: 12),
            const Text('التشخيصات المحفوظة',
                style: TextStyle(fontWeight: FontWeight.bold, fontSize: 16)),
            if (_brainDiagnoses.isEmpty && !_brainDiagnosesLoading)
              _emptyState('لا توجد تشخيصات بعد',
                  'اختر حادثة لبدء تحليلها بواسطة BARQ Brain'),
            ..._brainDiagnoses.map((diagnosis) => Card(
                  margin: const EdgeInsets.only(bottom: 10),
                  child: Padding(
                    padding: const EdgeInsets.all(14),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Row(children: [
                          Expanded(
                            child: Text(
                              (diagnosis['project_key'] ?? '').toString(),
                              style:
                                  const TextStyle(fontWeight: FontWeight.bold),
                            ),
                          ),
                          Text(
                            'الثقة: ${diagnosis['confidence'] ?? 'غير محددة'}',
                            style: const TextStyle(color: _gold, fontSize: 11),
                          ),
                        ]),
                        const SizedBox(height: 7),
                        Text((diagnosis['summary'] ?? '').toString()),
                        const SizedBox(height: 8),
                        Text(
                          'خطة الإصلاح: ${diagnosis['repair_summary'] ?? 'غير متاحة'}',
                          style: const TextStyle(
                              color: Colors.white70, fontSize: 12),
                        ),
                        Text(
                          'المخاطر: ${diagnosis['risk_level'] ?? 'غير محددة'} • الحالة: ${diagnosis['repair_status'] ?? diagnosis['status'] ?? '—'}',
                          style: const TextStyle(
                              color: Colors.white54, fontSize: 11),
                        ),
                        if ((diagnosis['branch_name'] ?? '')
                            .toString()
                            .isNotEmpty)
                          Text(
                            'الفرع المعزول: ${diagnosis['branch_name']}',
                            style: const TextStyle(
                                color: Colors.white54, fontSize: 11),
                          ),
                        if ((diagnosis['head_commit_short'] ?? '')
                            .toString()
                            .isNotEmpty)
                          Text(
                            'نسخة الاختبار: ${diagnosis['head_commit_short']}',
                            style: const TextStyle(
                                color: Colors.white54, fontSize: 11),
                          ),
                      ],
                    ),
                  ),
                )),
          ],
        ],
      );

  Future<void> _loadAudit({int page = 1}) async {
    if (_token.isEmpty) return;
    setState(() {
      _auditLoading = true;
      _auditError = '';
    });
    try {
      final query =
          Uri.encodeQueryComponent(_auditSearchController.text.trim());
      final data = await _getJson(
          '/v1/audit?q=' + query + '&page=' + page.toString() + '&pageSize=25');
      if (!mounted) return;
      setState(() {
        _auditEvents = (data['events'] as List? ?? [])
            .whereType<Map>()
            .map((item) => Map<String, dynamic>.from(item))
            .toList();
        _auditPage = (data['page'] as num?)?.toInt() ?? page;
        _auditTotalPages = (data['totalPages'] as num?)?.toInt() ?? 1;
        _auditTotal = (data['total'] as num?)?.toInt() ?? _auditEvents.length;
      });
    } catch (error) {
      if (!mounted) return;
      setState(
          () => _auditError = error.toString().replaceFirst('Exception: ', ''));
    } finally {
      if (mounted) setState(() => _auditLoading = false);
    }
  }

  Widget _auditView() => ListView(
        padding: const EdgeInsets.fromLTRB(16, 12, 16, 100),
        children: [
          const Text(
            'سجل النشاط والتدقيق',
            style: TextStyle(fontSize: 19, fontWeight: FontWeight.bold),
          ),
          const SizedBox(height: 6),
          const Text(
            'سجل للقراءة فقط للأحداث المسجلة على مساحة إدارة BARQ.',
            style: TextStyle(color: Colors.white60),
          ),
          const SizedBox(height: 14),
          TextField(
            controller: _auditSearchController,
            textInputAction: TextInputAction.search,
            onSubmitted: (_) => _loadAudit(page: 1),
            decoration: InputDecoration(
              hintText: 'ابحث بنوع الحدث أو الهدف',
              prefixIcon: const Icon(Icons.search),
              suffixIcon: IconButton(
                tooltip: 'بحث',
                onPressed: () => _loadAudit(page: 1),
                icon: const Icon(Icons.arrow_forward),
              ),
            ),
          ),
          const SizedBox(height: 8),
          Row(children: [
            Text('عدد الأحداث: $_auditTotal',
                style: const TextStyle(color: Colors.white70)),
            const Spacer(),
            IconButton(
              tooltip: 'تحديث السجل',
              onPressed:
                  _auditLoading ? null : () => _loadAudit(page: _auditPage),
              icon: const Icon(Icons.refresh),
            ),
          ]),
          if (_auditLoading) const LinearProgressIndicator(),
          if (_auditError.isNotEmpty)
            _emptyState('تعذر تحميل سجل النشاط', _auditError),
          if (_auditEvents.isEmpty && !_auditLoading)
            _emptyState(
              'لا توجد أحداث مسجلة',
              'ستظهر هنا تغييرات مساحة العمل والمهام والموافقات',
            )
          else
            ..._auditEvents.map((event) {
              final created = (event['created_at'] ?? '').toString();
              final details = event['details'] is Map
                  ? Map<String, dynamic>.from(event['details'] as Map)
                  : <String, dynamic>{};
              return Card(
                margin: const EdgeInsets.only(bottom: 9),
                child: Padding(
                  padding: const EdgeInsets.all(14),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        (event['event_type'] ?? 'event').toString(),
                        style: const TextStyle(
                          fontWeight: FontWeight.bold,
                          color: _gold,
                        ),
                      ),
                      const SizedBox(height: 5),
                      Text(
                        'الهدف: ${event['target_type'] ?? '-'} / ${event['target_id'] ?? '-'}',
                        style: const TextStyle(
                            fontSize: 12, color: Colors.white70),
                      ),
                      if (details.isNotEmpty)
                        Text(
                          details.entries
                              .map((entry) => '${entry.key}: ${entry.value}')
                              .join(' • '),
                          maxLines: 3,
                          overflow: TextOverflow.ellipsis,
                          style: const TextStyle(
                            fontSize: 11,
                            color: Colors.white54,
                          ),
                        ),
                      if (created.isNotEmpty)
                        Align(
                          alignment: AlignmentDirectional.centerStart,
                          child: Text(
                            created,
                            style: const TextStyle(
                              fontSize: 10,
                              color: Colors.white38,
                            ),
                          ),
                        ),
                    ],
                  ),
                ),
              );
            }),
          if (_auditTotalPages > 1)
            Row(
              mainAxisAlignment: MainAxisAlignment.center,
              children: [
                IconButton(
                  tooltip: 'السابق',
                  onPressed: _auditPage > 1 && !_auditLoading
                      ? () => _loadAudit(page: _auditPage - 1)
                      : null,
                  icon: const Icon(Icons.chevron_right),
                ),
                Text('$_auditPage / $_auditTotalPages'),
                IconButton(
                  tooltip: 'التالي',
                  onPressed: _auditPage < _auditTotalPages && !_auditLoading
                      ? () => _loadAudit(page: _auditPage + 1)
                      : null,
                  icon: const Icon(Icons.chevron_left),
                ),
              ],
            ),
        ],
      );

  Widget _emptyState(String title, String subtitle) => Card(
        child: Padding(
          padding: const EdgeInsets.all(24),
          child: Column(
            children: [
              const Icon(Icons.inbox_outlined, color: Colors.white38, size: 36),
              const SizedBox(height: 10),
              Text(title, style: const TextStyle(fontWeight: FontWeight.bold)),
              const SizedBox(height: 5),
              Text(
                subtitle,
                textAlign: TextAlign.center,
                style: const TextStyle(color: Colors.white60, fontSize: 12),
              ),
            ],
          ),
        ),
      );
}
