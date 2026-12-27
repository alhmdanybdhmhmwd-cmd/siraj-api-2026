import 'dart:async';
import 'dart:convert';
import 'dart:math';
import 'dart:io' show Platform;

import 'package:material_ui/material_ui.dart';
import 'package:flutter/services.dart';
import 'package:flutter_markdown/flutter_markdown.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:http/http.dart' as http;
import 'package:image_picker/image_picker.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:url_launcher/url_launcher.dart';

import 'models.dart';
import 'security.dart';

const _blue = Color(0xFF2785FF);
const _gold = Color(0xFFE8B95B);
const _surface = Color(0xFF151E31);
const _background = Color(0xFF0A1020);

void main() => runApp(const BarqAdminApp());

class BarqAdminApp extends StatelessWidget {
  const BarqAdminApp({super.key});

  @override
  Widget build(BuildContext context) => MaterialApp(
        debugShowCheckedModeBanner: false,
        title: 'BARQ Admin',
        localizationsDelegates: GlobalMaterialLocalizations.delegates,
        supportedLocales: const [Locale('ar'), Locale('en')],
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
        // ignore: deprecated_member_use — required for legacy flutter_markdown selection UI.
        builder: (context, child) => MaterialUiCompatibilityBridge(
          child: Directionality(
            textDirection: TextDirection.rtl,
            child: child ?? const SizedBox.shrink(),
          ),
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
  final http.Client _httpClient = http.Client();
  bool _sessionRestored = false;
  DateTime? _lastUsersFetchAt;
  DateTime? _lastGroupsFetchAt;
  DateTime? _lastOverviewFetchAt;
  String? _usersCacheKey;
  String? _groupsCacheKey;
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
  final TextEditingController _masterCodeController = TextEditingController();
  final TextEditingController _geminiApiKeyController = TextEditingController();
  final TextEditingController _geminiChatModelController =
      TextEditingController(text: 'gemini-3.8-flash');
  final TextEditingController _geminiVisionModelController =
      TextEditingController(text: 'gemini-3.8-flash');
  final TextEditingController _groqApiKeyController = TextEditingController();
  final TextEditingController _groqChatModelController =
      TextEditingController(text: 'qwen/qwen3.8-27b');
  final TextEditingController _groqVisionModelController =
      TextEditingController(text: 'qwen/qwen3.8-27b');
  final Map<String, bool> _namedAiProviderConfigured = {
    'gemini': false,
    'groq': false,
  };
  bool _namedAiProviderSaving = false;
  String _namedAiProviderError = '';
  final TextEditingController _railwayProjectTokenController =
      TextEditingController();
  String _railwayTokenType = "workspace";
  final TextEditingController _railwayProjectIdController =
      TextEditingController();
  final TextEditingController _railwayEnvironmentIdController =
      TextEditingController();
  final TextEditingController _railwayServiceIdController =
      TextEditingController();
  final TextEditingController _railwayVariableNameController =
      TextEditingController();
  final TextEditingController _railwayVariableValueController =
      TextEditingController();
  final TextEditingController _railwayDeploymentIdController =
      TextEditingController();
  final TextEditingController _railwayServiceNameController =
      TextEditingController();
  final TextEditingController _railwayServiceImageController =
      TextEditingController();
  final TextEditingController _railwayProjectNameController =
      TextEditingController();
  final TextEditingController _railwayEnvironmentNameController =
      TextEditingController();
  final TextEditingController _railwayDomainPortController =
      TextEditingController();
  final TextEditingController _railwayRepoController = TextEditingController();
  final TextEditingController _railwayBranchController =
      TextEditingController(text: 'main');
  final TextEditingController _railwayServiceStartCommandController =
      TextEditingController();
  final TextEditingController _railwayServiceRootDirectoryController =
      TextEditingController();
  Map<String, dynamic> _railwayOperationResult = {};
  bool _railwayOperationBusy = false;
  String _railwayOperationError = '';
  Map<String, dynamic> _railwayConnection = {};
  bool _railwayConnectionLoading = false;
  bool _railwayConnectionSaving = false;
  bool _railwayEditingConnection = false;
  String _railwayConnectionError = '';
  bool _guardianGithubConnected = false;
  bool _guardianGithubBusy = false;
  String _guardianGithubLogin = '';
  String _guardianGithubError = '';
  bool _guardianGithubCapabilitiesBusy = false;
  Map<String, dynamic> _guardianGithubCapabilities = {};
  String _guardianGithubCapabilitiesNote = '';
  final Map<String, Map<String, dynamic>> _guardianRepairStates = {};
  final Set<String> _guardianRepairBusy = <String>{};

  bool _masterLoginBusy = false;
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
  List<Map<String, dynamic>> _brainConversations = [];
  final Map<String, List<Map<String, dynamic>>> _brainMessageCache = {};
  DateTime? _lastBrainConversationsFetchAt;
  bool _brainConversationsLoading = false;
  String _brainConversationsError = '';
  String? _activeBrainConversationId;
  String _activeBrainConversationTitle = 'محادثة جديدة';
  List<Map<String, dynamic>> _activeBrainMessages = [];
  bool _brainChatLoadingHistory = false;
  bool _brainChatSending = false;
  String _brainChatProvider = 'gemini';
  final TextEditingController _brainChatController = TextEditingController();
  // Keep the composer focus node stable across MediaQuery/keyboard rebuilds.
  final FocusNode _brainChatFocusNode = FocusNode();
  final ScrollController _brainChatScrollController = ScrollController();
  Uint8List? _brainChatImageBytes;
  String _brainChatImageMime = 'image/jpeg';
  String _brainChatImageName = '';
  int _tab = 0;
  bool _loading = true;
  bool _online = false;
  bool _syncing = false;
  String? _cacheSavedAt;
  Timer? _outboxRetryTimer;
  int _outboxRetryAttempt = 0;
  bool _loadInProgress = false;
  bool _secondaryLoadInProgress = false;
  DateTime? _lastResumeSyncAt;
  DateTime? _lastSuccessfulSyncAt;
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
    _httpClient.close();
    WidgetsBinding.instance.removeObserver(this);
    _usersSearchController.dispose();
    _masterCodeController.dispose();
    _geminiApiKeyController.dispose();
    _geminiChatModelController.dispose();
    _geminiVisionModelController.dispose();
    _groqApiKeyController.dispose();
    _groqChatModelController.dispose();
    _groqVisionModelController.dispose();
    _railwayProjectTokenController.dispose();
    _railwayProjectIdController.dispose();
    _railwayEnvironmentIdController.dispose();
    _railwayServiceIdController.dispose();
    _railwayVariableNameController.dispose();
    _railwayVariableValueController.dispose();
    _railwayDeploymentIdController.dispose();
    _railwayServiceNameController.dispose();
    _railwayServiceImageController.dispose();
    _railwayProjectNameController.dispose();
    _railwayEnvironmentNameController.dispose();
    _railwayDomainPortController.dispose();
    _railwayRepoController.dispose();
    _railwayBranchController.dispose();
    _railwayServiceStartCommandController.dispose();
    _railwayServiceRootDirectoryController.dispose();
    _groupsSearchController.dispose();
    _auditSearchController.dispose();
    _brainChatController.dispose();
    _brainChatFocusNode.dispose();
    _brainChatScrollController.dispose();
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed) {
      final now = DateTime.now();
      final last = _lastResumeSyncAt;
      final lastSuccessful = _lastSuccessfulSyncAt;
      if ((last != null && now.difference(last) < const Duration(seconds: 5)) ||
          (lastSuccessful != null &&
              now.difference(lastSuccessful) < const Duration(seconds: 5))) {
        return;
      }
      _lastResumeSyncAt = now;
      unawaited(_load());
    }
  }

  // BARQ API hosts Admin under the isolated /admin namespace.
  // The user enters the service origin; every Admin API request is routed here.
  String get _base {
    final root = _apiBase.endsWith('/')
        ? _apiBase.substring(0, _apiBase.length - 1)
        : _apiBase;
    return root + '/admin';
  }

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
    if (_loadInProgress) return;
    _loadInProgress = true;
    try {
      final prefs = await SharedPreferences.getInstance();
      _apiBase = prefs.getString('barq_admin_api_base') ?? '';
      if (!_sessionRestored) {
        // Secure-storage reads are independent; resolve them together to reduce cold-start latency.
        _readCache(prefs);
        final credentials = await Future.wait<String?>([
          _secure.read(key: 'barq_admin_owner_token'),
          _secure.read(key: 'barq_admin_refresh_token'),
          _secure.read(key: 'barq_admin_session_id'),
        ]);
        _token = credentials[0] ?? '';
        _refreshToken = credentials[1] ?? '';
        _sessionId = credentials[2] ?? '';
        _sessionRestored = true;
      }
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
                : 'أدخل رمز المالك الرئيسي';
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
      final hasUsableCache = _workspace.isNotEmpty || _tasks.isNotEmpty;
      if (mounted)
        setState(() {
          // Keep the cached workspace visible while refreshing in the background.
          _loading = !hasUsableCache;
          _connectionMessage = 'جارٍ تحديث البيانات';
        });
      try {
        Future<Map<String, dynamic>> loadWorkspace() async {
          var response = await _httpClient
              .get(Uri.parse(_base + '/v1/workspace'), headers: _headers)
              .timeout(const Duration(seconds: 18));
          if (response.statusCode == 401 && await _refreshSession()) {
            response = await _httpClient
                .get(Uri.parse(_base + '/v1/workspace'), headers: _headers)
                .timeout(const Duration(seconds: 18));
          }
          if (response.statusCode == 401) {
            throw Exception('انتهت جلسة المالك؛ أدخل رمز المالك مجددًا');
          }
          if (response.statusCode != 200) {
            throw Exception(
              'تعذر تحميل مساحة العمل (' + response.statusCode.toString() + ')',
            );
          }
          return Map<String, dynamic>.from(jsonDecode(response.body) as Map);
        }

        // Load the data needed for the first screen first. Secondary panels
        // refresh in the background so audit/approval latency cannot delay app entry.
        final primaryResponses = await Future.wait([
          loadWorkspace(),
          _getJson('/v1/tasks'),
        ]);
        final workspaceData = primaryResponses[0];
        final taskData = primaryResponses[1];
        _workspace = Map<String, dynamic>.from(
          workspaceData['workspace'] as Map? ?? {},
        );
        _tasks = (taskData['tasks'] as List? ?? [])
            .whereType<Map>()
            .map((item) => AdminTask.fromJson(Map<String, dynamic>.from(item)))
            .toList();
        _mergeOutboxDrafts(prefs);
        await prefs.setString(_cacheWorkspace, jsonEncode(_workspace));
        await prefs.setString(
          _cacheTasks,
          jsonEncode(_tasks.map((task) => task.toJson()).toList()),
        );
        _cacheSavedAt = DateTime.now().toUtc().toIso8601String();
        await prefs.setString(_cacheSavedAtKey, _cacheSavedAt!);
        _online = true;
        _lastSuccessfulSyncAt = DateTime.now();
        _connectionMessage = 'متصل ومتزامن';
        if (mounted) setState(() => _loading = false);
        // Secondary panels never hold the first screen hostage.
        unawaited(_loadSecondaryWorkspaceData(prefs));
        // Retry queued tasks after the primary screen has fresh server data.
        unawaited(_syncOutbox(prefs));
      } catch (error) {
        _online = false;
        _connectionMessage = error.toString().replaceFirst('Exception: ', '');
      } finally {
        if (mounted) setState(() => _loading = false);
      }
    } finally {
      _loadInProgress = false;
    }
  }

  Future<void> _loadSecondaryWorkspaceData(SharedPreferences prefs) async {
    if (_secondaryLoadInProgress) return;
    _secondaryLoadInProgress = true;
    try {
      final responses = await Future.wait([
        _getJson('/v1/approvals'),
        _getJson('/v1/audit'),
      ]);
      final approvalData = responses[0];
      final auditData = responses[1];
      _approvals = (approvalData['approvals'] as List? ?? [])
          .whereType<Map>()
          .map(
              (item) => AdminApproval.fromJson(Map<String, dynamic>.from(item)))
          .toList();
      _auditEvents = (auditData['events'] as List? ?? [])
          .whereType<Map>()
          .map((item) => Map<String, dynamic>.from(item))
          .toList();
      _auditPage = (auditData['page'] as num?)?.toInt() ?? 1;
      _auditTotalPages = (auditData['totalPages'] as num?)?.toInt() ?? 1;
      _auditTotal =
          (auditData['total'] as num?)?.toInt() ?? _auditEvents.length;
      await Future.wait([
        prefs.setString(
            _cacheApprovals, jsonEncode(approvalData['approvals'] ?? [])),
        prefs.setString(_cacheAudit, jsonEncode(_auditEvents)),
      ]);
      if (mounted) setState(() {});
    } catch (_) {
      // Keep cached secondary panels; their failure must not mark the workspace offline.
    } finally {
      _secondaryLoadInProgress = false;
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
    var response = await _httpClient
        .get(Uri.parse(_base + path), headers: _headers)
        .timeout(const Duration(seconds: 18));
    if (response.statusCode == 401 && await _refreshSession()) {
      response = await _httpClient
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
      final result = await _httpClient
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

  Future<void> _loadPlatformGroups({int page = 1, bool force = false}) async {
    final queryText = _groupsSearchController.text.trim();
    final cacheKey = '$queryText|$page';
    if (!force &&
        _groupsCacheKey == cacheKey &&
        _platformGroups.isNotEmpty &&
        isAdminCacheFresh(_lastGroupsFetchAt, DateTime.now())) return;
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
      final query = Uri.encodeQueryComponent(queryText);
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
        _groupsCacheKey = cacheKey;
        _lastGroupsFetchAt = DateTime.now();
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

  Future<void> _loadPlatformOverview({bool force = false}) async {
    if (!force &&
        _platformOverview.isNotEmpty &&
        isAdminCacheFresh(_lastOverviewFetchAt, DateTime.now())) return;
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
      await Future.wait<void>([
        _loadPlatformConfiguration(),
        _loadNamedAiProviderSettings(),
        _loadGuardianGithubStatus(),
        _loadRailwayConnection(),
        _loadPlatformHealth(),
        _loadPlatformIncidents(),
      ]);
      _lastOverviewFetchAt = DateTime.now();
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

  Future<void> _loadRailwayConnection() async {
    if (_token.isEmpty) return;
    setState(() {
      _railwayConnectionLoading = true;
      _railwayConnectionError = '';
    });
    try {
      final data = await _getJson('/v1/platform/railway/connection');
      if (!mounted) return;
      final connection =
          Map<String, dynamic>.from(data['connection'] as Map? ?? {});
      setState(() {
        _railwayConnection = connection;
        _railwayTokenType =
            connection['tokenType'] == 'project' ? 'project' : 'workspace';
        if (_railwayProjectIdController.text.isEmpty) {
          _railwayProjectIdController.text =
              connection['projectId']?.toString() ?? '';
        }
        if (_railwayEnvironmentIdController.text.isEmpty) {
          _railwayEnvironmentIdController.text =
              connection['environmentId']?.toString() ?? '';
        }
        if (_railwayServiceIdController.text.isEmpty) {
          _railwayServiceIdController.text =
              connection['serviceId']?.toString() ?? '';
        }
      });
    } catch (error) {
      if (mounted)
        setState(() => _railwayConnectionError =
            error.toString().replaceFirst('Exception: ', ''));
    } finally {
      if (mounted) setState(() => _railwayConnectionLoading = false);
    }
  }

  Future<void> _saveRailwayConnection() async {
    final token = _railwayProjectTokenController.text.trim();
    final projectId = _railwayProjectIdController.text.trim();
    if (token.length < 12 ||
        (_railwayTokenType == 'workspace' && projectId.isEmpty)) {
      setState(() => _railwayConnectionError = _railwayTokenType == 'workspace'
          ? 'أدخل رمز مساحة العمل ومعرّف المشروع'
          : 'أدخل رمز المشروع');
      return;
    }
    setState(() {
      _railwayConnectionSaving = true;
      _railwayConnectionError = '';
    });
    try {
      Future<http.Response> submit() => _httpClient
          .put(
            Uri.parse(_base + '/v1/platform/railway/connection'),
            headers: _headers,
            body: jsonEncode({
              'projectToken': token,
              'tokenType': _railwayTokenType,
              'projectId': projectId,
              'environmentId': _railwayEnvironmentIdController.text.trim(),
              'serviceId': _railwayServiceIdController.text.trim(),
            }),
          )
          .timeout(const Duration(seconds: 25));
      var result = await submit();
      if (result.statusCode == 401 && await _refreshSession())
        result = await submit();
      final payload = result.body.isNotEmpty
          ? Map<String, dynamic>.from(jsonDecode(result.body) as Map)
          : <String, dynamic>{};
      if (result.statusCode != 200 || payload['connected'] != true) {
        final code =
            payload['error']?.toString() ?? result.statusCode.toString();
        throw Exception('تعذر ربط Railway: ' + code);
      }
      _railwayProjectTokenController.clear();
      if (mounted) setState(() => _railwayEditingConnection = false);
      await _loadRailwayConnection();
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(
              content: Text('تم التحقق من مشروع Railway وحفظ الربط المشفر')),
        );
      }
    } catch (error) {
      if (mounted)
        setState(() => _railwayConnectionError =
            error.toString().replaceFirst('Exception: ', ''));
    } finally {
      if (mounted) setState(() => _railwayConnectionSaving = false);
    }
  }

  Future<void> _runRailwayOperation(
    String action, {
    Map<String, dynamic> extra = const {},
    bool requiresApproval = false,
  }) async {
    if (_railwayOperationBusy) return;
    var approved = false;
    if (requiresApproval) {
      final confirmed = await showDialog<bool>(
        context: context,
        builder: (dialogContext) => AlertDialog(
          title: const Text('تأكيد تنفيذ عملية Railway'),
          content: Text('سيُنفّذ BARQ Brain العملية: ' +
              action +
              '. راجع المشروع والبيئة والخدمة قبل الموافقة.'),
          actions: [
            TextButton(
                onPressed: () => Navigator.pop(dialogContext, false),
                child: const Text('إلغاء')),
            FilledButton(
                onPressed: () => Navigator.pop(dialogContext, true),
                child: const Text('أوافق على التنفيذ')),
          ],
        ),
      );
      if (confirmed != true) return;
      approved = true;
    }
    setState(() {
      _railwayOperationBusy = true;
      _railwayOperationError = '';
    });
    try {
      final args = <String, dynamic>{
        'environmentId': _railwayEnvironmentIdController.text.trim(),
        'serviceId': _railwayServiceIdController.text.trim(),
        ...extra,
      };
      Future<http.Response> submit() => _httpClient
          .post(
            Uri.parse(_base + '/v1/platform/railway/operation'),
            headers: _headers,
            body: jsonEncode(
                {'action': action, 'args': args, 'approved': approved}),
          )
          .timeout(const Duration(seconds: 30));
      var result = await submit();
      if (result.statusCode == 401 && await _refreshSession())
        result = await submit();
      final payload = result.body.isNotEmpty
          ? Map<String, dynamic>.from(jsonDecode(result.body) as Map)
          : <String, dynamic>{};
      if (result.statusCode != 200 || payload['ok'] != true) {
        throw Exception('تعذر تنفيذ العملية: ' +
            (payload['error']?.toString() ?? result.statusCode.toString()));
      }
      if (mounted) setState(() => _railwayOperationResult = payload);
    } catch (error) {
      if (mounted)
        setState(() => _railwayOperationError =
            error.toString().replaceFirst('Exception: ', ''));
    } finally {
      if (mounted) setState(() => _railwayOperationBusy = false);
    }
  }

  Widget _railwayOperationsCard() {
    final connected = _railwayConnection['connected'] == true;
    final output = const JsonEncoder.withIndent('  ')
        .convert(_railwayOperationResult['data'] ?? {});
    return Card(
      child: Padding(
        padding: const EdgeInsets.all(16),
        child:
            Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          const Text('عمليات Railway',
              style: TextStyle(fontSize: 17, fontWeight: FontWeight.w800)),
          const Text(
              'عمليات القراءة لا تغيّر الموارد. كل تعديل يطلب موافقة صريحة قبل إرساله إلى Railway.',
              style:
                  TextStyle(color: Colors.white60, fontSize: 11, height: 1.4)),
          const SizedBox(height: 10),
          Wrap(spacing: 8, runSpacing: 8, children: [
            OutlinedButton(
                onPressed: !connected || _railwayOperationBusy
                    ? null
                    : () => _runRailwayOperation('project'),
                child: const Text('بيانات المشروع')),
            OutlinedButton(
                onPressed: !connected || _railwayOperationBusy
                    ? null
                    : () => _runRailwayOperation('environments'),
                child: const Text('البيئات')),
            OutlinedButton(
                onPressed: !connected || _railwayOperationBusy
                    ? null
                    : () => _runRailwayOperation('services'),
                child: const Text('الخدمات')),
            OutlinedButton(
                onPressed: !connected || _railwayOperationBusy
                    ? null
                    : () => _runRailwayOperation('deployments'),
                child: const Text('النشرات')),
            OutlinedButton(
                onPressed: !connected || _railwayOperationBusy
                    ? null
                    : () => _runRailwayOperation('variables'),
                child: const Text('أسماء المتغيرات')),
            OutlinedButton(
                onPressed: !connected || _railwayOperationBusy
                    ? null
                    : () => _runRailwayOperation('service_instance'),
                child: const Text('إعدادات الخدمة')),
            OutlinedButton(
                onPressed: !connected || _railwayOperationBusy
                    ? null
                    : () => _runRailwayOperation('metrics'),
                child: const Text('الموارد والأداء')),
          ]),
          const SizedBox(height: 12),
          TextField(
              controller: _railwayDeploymentIdController,
              decoration: const InputDecoration(
                  labelText: 'معرّف النشر للسجلات أو إعادة التشغيل أو التراجع',
                  border: OutlineInputBorder())),
          const SizedBox(height: 8),
          Wrap(spacing: 8, runSpacing: 8, children: [
            OutlinedButton(
                onPressed: !connected || _railwayOperationBusy
                    ? null
                    : () => _runRailwayOperation('deployment_logs', extra: {
                          'deploymentId':
                              _railwayDeploymentIdController.text.trim()
                        }),
                child: const Text('عرض السجلات')),
            FilledButton.tonal(
                onPressed: !connected || _railwayOperationBusy
                    ? null
                    : () => _runRailwayOperation('restart_deployment',
                        extra: {
                          'deploymentId':
                              _railwayDeploymentIdController.text.trim()
                        },
                        requiresApproval: true),
                child: const Text('إعادة تشغيل النشر')),
            FilledButton.tonal(
                onPressed: !connected || _railwayOperationBusy
                    ? null
                    : () =>
                        _runRailwayOperation('deploy', requiresApproval: true),
                child: const Text('نشر الخدمة')),
            FilledButton.tonal(
                onPressed: !connected || _railwayOperationBusy
                    ? null
                    : () => _runRailwayOperation('redeploy',
                        requiresApproval: true),
                child: const Text('إعادة النشر')),
            FilledButton.tonal(
                onPressed: !connected || _railwayOperationBusy
                    ? null
                    : () => _runRailwayOperation('rollback_deployment',
                        extra: {
                          'deploymentId':
                              _railwayDeploymentIdController.text.trim()
                        },
                        requiresApproval: true),
                child: const Text('تراجع للنشر المحدد')),
            FilledButton.tonal(
                onPressed: !connected || _railwayOperationBusy
                    ? null
                    : () => _runRailwayOperation('stop_deployment',
                        extra: {
                          'deploymentId':
                              _railwayDeploymentIdController.text.trim()
                        },
                        requiresApproval: true),
                child: const Text('إيقاف النشر')),
            FilledButton.tonal(
                onPressed: !connected || _railwayOperationBusy
                    ? null
                    : () => _runRailwayOperation('cancel_deployment',
                        extra: {
                          'deploymentId':
                              _railwayDeploymentIdController.text.trim()
                        },
                        requiresApproval: true),
                child: const Text('إلغاء النشر الجاري')),
          ]),
          const Divider(height: 24),
          TextField(
              controller: _railwayEnvironmentNameController,
              decoration: const InputDecoration(
                  labelText: 'اسم البيئة', border: OutlineInputBorder())),
          Wrap(spacing: 8, runSpacing: 8, children: [
            FilledButton.tonal(
                onPressed: !connected || _railwayOperationBusy
                    ? null
                    : () => _runRailwayOperation('create_environment',
                        extra: {
                          'name': _railwayEnvironmentNameController.text.trim()
                        },
                        requiresApproval: true),
                child: const Text('إنشاء بيئة')),
            OutlinedButton(
                onPressed: !connected || _railwayOperationBusy
                    ? null
                    : () => _runRailwayOperation('rename_environment',
                        extra: {
                          'name': _railwayEnvironmentNameController.text.trim()
                        },
                        requiresApproval: true),
                child: const Text('تغيير اسم البيئة')),
            OutlinedButton(
                onPressed: !connected || _railwayOperationBusy
                    ? null
                    : () => _runRailwayOperation('delete_environment',
                        requiresApproval: true),
                child: const Text('حذف البيئة المحددة')),
            OutlinedButton(
                onPressed: !connected || _railwayOperationBusy
                    ? null
                    : () => _runRailwayOperation('environment_logs'),
                child: const Text('سجلات البيئة')),
          ]),
          const Divider(height: 24),
          TextField(
              controller: _railwayProjectNameController,
              decoration: const InputDecoration(
                  labelText: 'اسم المشروع', border: OutlineInputBorder())),
          OutlinedButton(
              onPressed: !connected || _railwayOperationBusy
                  ? null
                  : () => _runRailwayOperation('rename_project',
                      extra: {
                        'name': _railwayProjectNameController.text.trim()
                      },
                      requiresApproval: true),
              child: const Text('تغيير اسم المشروع')),
          TextField(
              controller: _railwayRepoController,
              decoration: const InputDecoration(
                  labelText: 'مستودع GitHub (owner/repo)',
                  border: OutlineInputBorder())),
          const SizedBox(height: 8),
          TextField(
              controller: _railwayBranchController,
              decoration: const InputDecoration(
                  labelText: 'فرع GitHub', border: OutlineInputBorder())),
          OutlinedButton(
              onPressed: !connected || _railwayOperationBusy
                  ? null
                  : () => _runRailwayOperation('connect_service',
                      extra: {
                        'repo': _railwayRepoController.text.trim(),
                        'branch': _railwayBranchController.text.trim()
                      },
                      requiresApproval: true),
              child: const Text('ربط الخدمة بمستودع GitHub')),
          OutlinedButton(
              onPressed: !connected || _railwayOperationBusy
                  ? null
                  : () => _runRailwayOperation('disconnect_service',
                      requiresApproval: true),
              child: const Text('فصل الخدمة عن GitHub')),
          const Divider(height: 24),
          TextField(
              controller: _railwayServiceNameController,
              decoration: const InputDecoration(
                  labelText: 'اسم الخدمة أو الخدمة الجديدة',
                  border: OutlineInputBorder())),
          const SizedBox(height: 8),
          TextField(
              controller: _railwayServiceImageController,
              decoration: const InputDecoration(
                  labelText: 'صورة Docker لإنشاء خدمة جديدة (اختياري)',
                  border: OutlineInputBorder())),
          const SizedBox(height: 8),
          Wrap(spacing: 8, runSpacing: 8, children: [
            FilledButton.tonal(
                onPressed: !connected || _railwayOperationBusy
                    ? null
                    : () => _runRailwayOperation('create_service',
                        extra: {
                          'name': _railwayServiceNameController.text.trim(),
                          'image': _railwayServiceImageController.text.trim()
                        },
                        requiresApproval: true),
                child: const Text('إنشاء خدمة')),
            OutlinedButton(
                onPressed: !connected || _railwayOperationBusy
                    ? null
                    : () => _runRailwayOperation('rename_service',
                        extra: {
                          'name': _railwayServiceNameController.text.trim()
                        },
                        requiresApproval: true),
                child: const Text('تغيير اسم الخدمة')),
            OutlinedButton(
                onPressed: !connected || _railwayOperationBusy
                    ? null
                    : () => _runRailwayOperation('delete_service',
                        requiresApproval: true),
                child: const Text('حذف الخدمة المحددة')),
          ]),
          const SizedBox(height: 8),
          TextField(
              controller: _railwayServiceStartCommandController,
              decoration: const InputDecoration(
                  labelText: 'أمر تشغيل الخدمة (اختياري)',
                  border: OutlineInputBorder())),
          const SizedBox(height: 8),
          TextField(
              controller: _railwayServiceRootDirectoryController,
              decoration: const InputDecoration(
                  labelText: 'مجلد الجذر (اختياري)',
                  border: OutlineInputBorder())),
          OutlinedButton(
              onPressed: !connected || _railwayOperationBusy
                  ? null
                  : () {
                      final settings = <String, dynamic>{};
                      if (_railwayServiceStartCommandController.text
                          .trim()
                          .isNotEmpty) {
                        settings['startCommand'] =
                            _railwayServiceStartCommandController.text.trim();
                      }
                      if (_railwayServiceRootDirectoryController.text
                          .trim()
                          .isNotEmpty) {
                        settings['rootDirectory'] =
                            _railwayServiceRootDirectoryController.text.trim();
                      }
                      _runRailwayOperation('update_service_settings',
                          extra: {'settings': settings},
                          requiresApproval: true);
                    },
              child: const Text('تعديل إعدادات الخدمة')),
          const Divider(height: 24),
          OutlinedButton(
              onPressed: !connected || _railwayOperationBusy
                  ? null
                  : () => _runRailwayOperation('service_instance_limits'),
              child: const Text('حدود موارد الخدمة')),
          OutlinedButton(
              onPressed: !connected || _railwayOperationBusy
                  ? null
                  : () => _runRailwayOperation('domains'),
              child: const Text('عرض نطاقات الخدمة')),
          TextField(
              controller: _railwayDomainPortController,
              keyboardType: TextInputType.number,
              decoration: const InputDecoration(
                  labelText: 'منفذ النطاق (اختياري)',
                  border: OutlineInputBorder())),
          OutlinedButton(
              onPressed: !connected || _railwayOperationBusy
                  ? null
                  : () => _runRailwayOperation('create_service_domain',
                      extra: {
                        'targetPort': int.tryParse(
                            _railwayDomainPortController.text.trim())
                      },
                      requiresApproval: true),
              child: const Text('إنشاء نطاق Railway')),
          const Divider(height: 24),
          TextField(
              controller: _railwayVariableNameController,
              decoration: const InputDecoration(
                  labelText: 'اسم المتغير', border: OutlineInputBorder())),
          const SizedBox(height: 8),
          TextField(
              controller: _railwayVariableValueController,
              obscureText: true,
              decoration: const InputDecoration(
                  labelText: 'قيمة المتغير (سرية)',
                  border: OutlineInputBorder())),
          const SizedBox(height: 8),
          Row(children: [
            Expanded(
                child: FilledButton.tonal(
                    onPressed: !connected || _railwayOperationBusy
                        ? null
                        : () => _runRailwayOperation('upsert_variable',
                            extra: {
                              'name':
                                  _railwayVariableNameController.text.trim(),
                              'value': _railwayVariableValueController.text
                            },
                            requiresApproval: true),
                    child: const Text('حفظ المتغير'))),
            const SizedBox(width: 8),
            Expanded(
                child: OutlinedButton(
                    onPressed: !connected || _railwayOperationBusy
                        ? null
                        : () => _runRailwayOperation('delete_variable',
                            extra: {
                              'name': _railwayVariableNameController.text.trim()
                            },
                            requiresApproval: true),
                    child: const Text('حذف المتغير'))),
          ]),
          if (_railwayOperationBusy) const LinearProgressIndicator(),
          if (_railwayOperationError.isNotEmpty)
            Text(_railwayOperationError,
                style:
                    const TextStyle(color: Colors.orangeAccent, fontSize: 12)),
          if (_railwayOperationResult.isNotEmpty) ...[
            const SizedBox(height: 10),
            Text('نتيجة العملية: ${_railwayOperationResult['action'] ?? ''}',
                style: const TextStyle(fontWeight: FontWeight.w700)),
            SelectableText(output,
                style: const TextStyle(fontSize: 11, color: Colors.white70)),
          ],
        ]),
      ),
    );
  }

  Future<void> _disconnectRailway() async {
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        title: const Text('فصل Railway'),
        content: const Text(
            'سيتم حذف رمز الربط المشفر من BARQ Admin. لن يتم حذف مشروعك أو خدماته.'),
        actions: [
          TextButton(
              onPressed: () => Navigator.pop(dialogContext, false),
              child: const Text('إلغاء')),
          FilledButton(
              onPressed: () => Navigator.pop(dialogContext, true),
              child: const Text('فصل الربط')),
        ],
      ),
    );
    if (confirmed != true) return;
    try {
      var result = await _httpClient
          .delete(
            Uri.parse(_base + '/v1/platform/railway/connection'),
            headers: _headers,
          )
          .timeout(const Duration(seconds: 20));
      if (result.statusCode == 401 && await _refreshSession()) {
        result = await _httpClient
            .delete(Uri.parse(_base + '/v1/platform/railway/connection'),
                headers: _headers)
            .timeout(const Duration(seconds: 20));
      }
      if (result.statusCode != 200) throw Exception('تعذر فصل الربط');
      await _loadRailwayConnection();
      if (mounted) setState(() => _railwayConnection = {'connected': false});
    } catch (error) {
      if (mounted)
        setState(() => _railwayConnectionError =
            error.toString().replaceFirst('Exception: ', ''));
    }
  }

  Widget _railwayConnectionDetail(String label, dynamic value) {
    final text = value?.toString() ?? '';
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 3),
      child: Row(children: [
        Expanded(
            child: Text(label,
                style: const TextStyle(color: Colors.white60, fontSize: 12))),
        const SizedBox(width: 8),
        Flexible(
            child: Text(text.isEmpty ? 'غير محدد' : text,
                textAlign: TextAlign.end,
                style: const TextStyle(fontSize: 12))),
      ]),
    );
  }

  Widget _railwayConnectionCard() {
    final connected = _railwayConnection['connected'] == true;
    return Card(
      child: Padding(
        padding: const EdgeInsets.all(16),
        child:
            Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          const Text('ربط Railway وإدارة المشروع',
              style: TextStyle(fontSize: 17, fontWeight: FontWeight.w800)),
          const SizedBox(height: 6),
          Text(
            connected
                ? 'المشروع المرتبط: ${_railwayConnection['projectName'] ?? _railwayConnection['projectId']}'
                : 'اربط رمز Project Token الخاص بمشروع BARQ Preview. يُرسل إلى الخادم مباشرة ويُحفظ مشفرًا، ولا يُحفظ في الهاتف.',
            style: const TextStyle(
                color: Colors.white60, fontSize: 12, height: 1.4),
          ),
          if (_railwayConnectionLoading) const LinearProgressIndicator(),
          const SizedBox(height: 10),
          if (connected && !_railwayEditingConnection) ...[
            _railwayConnectionDetail(
                'معرّف المشروع', _railwayConnection['projectId']),
            _railwayConnectionDetail(
                'معرّف البيئة', _railwayConnection['environmentId']),
            _railwayConnectionDetail(
                'معرّف الخدمة', _railwayConnection['serviceId']),
            _railwayConnectionDetail(
                'نوع الربط',
                _railwayConnection['tokenType'] == 'project'
                    ? 'Project Token'
                    : 'Workspace Token'),
            const SizedBox(height: 8),
            const Text(
              'يستخدم BARQ Admin بيانات الربط المحفوظة تلقائيًا. الرمز مشفر على الخادم ولا يُطلب منك عند كل دخول.',
              style:
                  TextStyle(color: Colors.white60, fontSize: 12, height: 1.4),
            ),
            TextButton.icon(
              onPressed: _railwayConnectionSaving
                  ? null
                  : () => setState(() => _railwayEditingConnection = true),
              icon: const Icon(Icons.edit_outlined),
              label: const Text('تحديث بيانات الربط'),
            ),
          ] else ...[
            TextField(
                controller: _railwayProjectIdController,
                decoration: const InputDecoration(
                    labelText: 'معرّف مشروع Railway',
                    border: OutlineInputBorder())),
            const SizedBox(height: 8),
            TextField(
                controller: _railwayEnvironmentIdController,
                decoration: const InputDecoration(
                    labelText: 'معرّف البيئة (اختياري)',
                    border: OutlineInputBorder())),
            const SizedBox(height: 8),
            TextField(
                controller: _railwayServiceIdController,
                decoration: const InputDecoration(
                    labelText: 'معرّف الخدمة (اختياري)',
                    border: OutlineInputBorder())),
            const SizedBox(height: 8),
            DropdownButtonFormField<String>(
              key: ValueKey(_railwayTokenType),
              initialValue: _railwayTokenType,
              isExpanded: true,
              menuMaxHeight: 320,
              decoration: const InputDecoration(
                  labelText: 'نوع رمز Railway', border: OutlineInputBorder()),
              items: const [
                DropdownMenuItem(
                  value: 'workspace',
                  child: Text('رمز مساحة العمل — إدارة أوسع',
                      maxLines: 1, overflow: TextOverflow.ellipsis),
                ),
                DropdownMenuItem(
                  value: 'project',
                  child: Text('رمز المشروع — بيئة واحدة ونشر وسجلات',
                      maxLines: 1, overflow: TextOverflow.ellipsis),
                ),
              ],
              onChanged: (value) {
                if (value != null) setState(() => _railwayTokenType = value);
              },
            ),
            const SizedBox(height: 8),
            TextField(
                controller: _railwayProjectTokenController,
                obscureText: true,
                enableSuggestions: false,
                autocorrect: false,
                decoration: InputDecoration(
                    labelText: _railwayTokenType == 'project'
                        ? 'Project Token'
                        : 'Workspace Token',
                    border: const OutlineInputBorder())),
            const Text(
                'أدخل الرمز فقط عند إنشاء الربط أو تحديثه. لا ترسل الرمز في المحادثة.',
                style: TextStyle(
                    color: Colors.white54, fontSize: 11, height: 1.4)),
            if (connected)
              TextButton(
                onPressed: () {
                  _railwayProjectIdController.text =
                      _railwayConnection['projectId']?.toString() ?? '';
                  _railwayEnvironmentIdController.text =
                      _railwayConnection['environmentId']?.toString() ?? '';
                  _railwayServiceIdController.text =
                      _railwayConnection['serviceId']?.toString() ?? '';
                  _railwayProjectTokenController.clear();
                  _railwayTokenType =
                      _railwayConnection['tokenType'] == 'project'
                          ? 'project'
                          : 'workspace';
                  setState(() => _railwayEditingConnection = false);
                },
                child: const Text('إلغاء التحديث والاحتفاظ بالربط الحالي'),
              ),
          ],
          if (_railwayConnectionError.isNotEmpty) ...[
            const SizedBox(height: 8),
            Text(_railwayConnectionError,
                style:
                    const TextStyle(color: Colors.orangeAccent, fontSize: 12)),
          ],
          const SizedBox(height: 10),
          if (!connected || _railwayEditingConnection)
            FilledButton.icon(
              onPressed:
                  _railwayConnectionSaving ? null : _saveRailwayConnection,
              icon: _railwayConnectionSaving
                  ? const SizedBox(
                      width: 16,
                      height: 16,
                      child: CircularProgressIndicator(strokeWidth: 2))
                  : const Icon(Icons.link),
              label: Text(_railwayConnectionSaving
                  ? 'جارٍ التحقق والربط'
                  : connected
                      ? 'تحقق من الرمز واحفظ التحديث'
                      : 'تحقق من الرمز واربط المشروع'),
            ),
          if (connected)
            TextButton.icon(
              onPressed: _railwayConnectionSaving ? null : _disconnectRailway,
              icon: const Icon(Icons.link_off),
              label: const Text('فصل الرمز من التطبيق'),
            ),
          const Text(
            'الربط مشفر على الخادم. يمكنك قراءة إعدادات المشروع والخدمات والسجلات والموارد، وإجراء التعديلات بعد تأكيدك. لا تظهر قيم المتغيرات السرية في التطبيق.',
            style: TextStyle(color: Colors.white54, fontSize: 11, height: 1.4),
          ),
        ]),
      ),
    );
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

  Future<void> _loadGuardianGithubStatus() async {
    if (_token.isEmpty) return;
    try {
      final data = await _getJson('/v1/brain/guardian/github/status');
      if (!mounted) return;
      setState(() {
        _guardianGithubConnected = data['connected'] == true;
        _guardianGithubLogin = (data['login'] ?? '').toString();
        _guardianGithubError = '';
      });
    } catch (error) {
      if (mounted)
        setState(() => _guardianGithubError =
            error.toString().replaceFirst('Exception: ', ''));
    }
  }

  Future<void> _loadGuardianGithubCapabilities() async {
    if (_token.isEmpty ||
        !_guardianGithubConnected ||
        _guardianGithubCapabilitiesBusy) return;
    setState(() => _guardianGithubCapabilitiesBusy = true);
    try {
      final data = await _getJson('/v1/brain/guardian/github/capabilities');
      if (!mounted) return;
      setState(() {
        _guardianGithubCapabilities = data['capabilities'] is Map
            ? Map<String, dynamic>.from(data['capabilities'] as Map)
            : {};
        _guardianGithubCapabilitiesNote = (data['note'] ?? '').toString();
        _guardianGithubError = '';
      });
    } catch (error) {
      if (mounted)
        setState(() => _guardianGithubError =
            error.toString().replaceFirst('Exception: ', ''));
    } finally {
      if (mounted) setState(() => _guardianGithubCapabilitiesBusy = false);
    }
  }

  String _guardianCapabilityLabel(String key) {
    const labels = <String, String>{
      'contentsWrite': 'صلاحية الرمز لكتابة الملفات والفروع',
      'repositoryPushAccess': 'صلاحية حساب GitHub على المستودع',
      'pullRequestsRead': 'قراءة طلبات المراجعة',
      'pullRequestsWrite': 'إنشاء طلبات المراجعة',
      'actionsRead': 'قراءة GitHub Actions',
      'actionsWrite': 'تشغيل وإدارة Actions',
      'workflowsWrite': 'تعديل ملفات Workflows',
    };
    return labels[key] ?? key;
  }

  String _guardianCapabilityStatus(dynamic value) {
    final status =
        value is Map ? (value['status'] ?? 'unknown').toString() : 'unknown';
    if (status == 'granted') return 'متاح ومثبت';
    if (status == 'missing') return 'غير متاح';
    return 'غير مثبت بعد';
  }

  Future<void> _connectGuardianGithub() async {
    if (_guardianGithubBusy || _token.isEmpty) return;
    setState(() {
      _guardianGithubBusy = true;
      _guardianGithubError = '';
    });
    try {
      var start = await _httpClient
          .post(Uri.parse(_base + '/v1/brain/guardian/github/connect/start'),
              headers: _headers, body: '{}')
          .timeout(const Duration(seconds: 18));
      if (start.statusCode == 401 && await _refreshSession()) {
        start = await _httpClient
            .post(Uri.parse(_base + '/v1/brain/guardian/github/connect/start'),
                headers: _headers, body: '{}')
            .timeout(const Duration(seconds: 18));
      }
      if (start.statusCode != 200) {
        throw Exception(
            'تعذر بدء ربط GitHub (' + start.statusCode.toString() + ')');
      }
      final details = Map<String, dynamic>.from(jsonDecode(start.body) as Map);
      final userCode = (details['userCode'] ?? '').toString();
      final verifyUri =
          Uri.parse((details['verificationUri'] ?? '').toString());
      final accepted = await showDialog<bool>(
        context: context,
        barrierDismissible: false,
        builder: (dialogContext) => AlertDialog(
          title: const Text('ربط GitHub مع BARQ Guardian'),
          content: Column(mainAxisSize: MainAxisSize.min, children: [
            const Text(
                'افتح GitHub، سجّل الدخول، ثم أدخل رمز الربط التالي. لا تشارك الرمز مع أي شخص.'),
            const SizedBox(height: 16),
            SelectableText(userCode,
                textAlign: TextAlign.center,
                style: const TextStyle(
                    fontSize: 25,
                    fontWeight: FontWeight.w800,
                    letterSpacing: 2)),
          ]),
          actions: [
            TextButton(
                onPressed: () async {
                  await launchUrl(verifyUri,
                      mode: LaunchMode.externalApplication);
                },
                child: const Text('فتح GitHub')),
            FilledButton(
                onPressed: () => Navigator.pop(dialogContext, true),
                child: const Text('تمت الموافقة')),
            TextButton(
                onPressed: () => Navigator.pop(dialogContext, false),
                child: const Text('إلغاء')),
          ],
        ),
      );
      if (accepted != true) return;
      var interval =
          ((details['interval'] as num?)?.toInt() ?? 5).clamp(5, 30).toInt();
      final attempts =
          (((details['expiresIn'] as num?)?.toInt() ?? 900) / interval).ceil();
      var connected = false;
      for (var attempt = 0; attempt < attempts && mounted; attempt++) {
        await Future.delayed(Duration(seconds: interval));
        final poll = await _httpClient
            .post(Uri.parse(_base + '/v1/brain/guardian/github/connect/poll'),
                headers: _headers, body: '{}')
            .timeout(const Duration(seconds: 18));
        if (poll.statusCode != 200) {
          throw Exception(
              'تعذر إكمال ربط GitHub (' + poll.statusCode.toString() + ')');
        }
        final state = Map<String, dynamic>.from(jsonDecode(poll.body) as Map);
        if (state['status'] == 'connected') {
          connected = true;
          if (mounted)
            setState(() {
              _guardianGithubConnected = true;
              _guardianGithubLogin = (state['login'] ?? '').toString();
            });
          break;
        }
        interval = ((state['retryAfterSeconds'] as num?)?.toInt() ?? interval)
            .clamp(5, 60)
            .toInt();
      }
      if (!connected) throw Exception('انتهت مهلة ربط GitHub؛ أعد المحاولة');
    } catch (error) {
      if (mounted)
        setState(() => _guardianGithubError =
            error.toString().replaceFirst('Exception: ', ''));
    } finally {
      if (mounted) setState(() => _guardianGithubBusy = false);
    }
  }

  Future<void> _disconnectGuardianGithub() async {
    if (_guardianGithubBusy) return;
    setState(() {
      _guardianGithubBusy = true;
      _guardianGithubError = '';
    });
    try {
      final result = await _httpClient
          .delete(Uri.parse(_base + '/v1/brain/guardian/github/connect'),
              headers: _headers)
          .timeout(const Duration(seconds: 18));
      if (result.statusCode != 200) throw Exception('تعذر إلغاء ربط GitHub');
      if (mounted)
        setState(() {
          _guardianGithubConnected = false;
          _guardianGithubLogin = '';
        });
    } catch (error) {
      if (mounted)
        setState(() => _guardianGithubError =
            error.toString().replaceFirst('Exception: ', ''));
    } finally {
      if (mounted) setState(() => _guardianGithubBusy = false);
    }
  }

  Widget _guardianGithubSettingsCard() => Card(
        child: Padding(
          padding: const EdgeInsets.all(16),
          child:
              Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            const Text('ربط GitHub للحارس BARQ Guardian',
                style: TextStyle(fontSize: 16, fontWeight: FontWeight.w800)),
            const SizedBox(height: 6),
            const Text(
                'يسمح للحارس بإنشاء فروع إصلاح وطلبات مراجعة داخل مستودع BARQ فقط. لا دمج ولا نشر تلقائي.',
                style: TextStyle(
                    color: Colors.white60, fontSize: 12, height: 1.5)),
            const SizedBox(height: 10),
            Text(_guardianGithubConnected
                ? 'متصل بالحساب: ' + _guardianGithubLogin
                : 'غير مربوط'),
            if (_guardianGithubError.isNotEmpty)
              Text(_guardianGithubError,
                  style:
                      const TextStyle(color: Colors.redAccent, fontSize: 12)),
            if (_guardianGithubCapabilities.isNotEmpty) ...[
              const SizedBox(height: 8),
              const Text('صلاحيات الحارس',
                  style: TextStyle(fontWeight: FontWeight.w700)),
              ..._guardianGithubCapabilities.entries.map((entry) => Padding(
                    padding: const EdgeInsets.symmetric(vertical: 3),
                    child: Row(children: [
                      Expanded(
                          child: Text(_guardianCapabilityLabel(entry.key),
                              style: const TextStyle(fontSize: 12))),
                      Text(_guardianCapabilityStatus(entry.value),
                          style: TextStyle(
                              fontSize: 11,
                              color: (entry.value is Map &&
                                      entry.value['status'] == 'granted')
                                  ? const Color(0xFF6DD6A4)
                                  : entry.value is Map &&
                                          entry.value['status'] == 'missing'
                                      ? Colors.redAccent
                                      : _gold)),
                    ]),
                  )),
              if (_guardianGithubCapabilitiesNote.isNotEmpty)
                Text(_guardianGithubCapabilitiesNote,
                    style:
                        const TextStyle(color: Colors.white54, fontSize: 10)),
            ],
            const SizedBox(height: 8),
            if (_guardianGithubBusy) const LinearProgressIndicator(),
            if (_guardianGithubConnected)
              OutlinedButton.icon(
                onPressed: _guardianGithubCapabilitiesBusy
                    ? null
                    : _loadGuardianGithubCapabilities,
                icon: const Icon(Icons.fact_check_outlined),
                label: Text(_guardianGithubCapabilitiesBusy
                    ? 'يفحص الصلاحيات…'
                    : 'فحص صلاحيات GitHub دون إعادة الربط'),
              ),
            if (_guardianGithubConnected)
              OutlinedButton.icon(
                  onPressed:
                      _guardianGithubBusy ? null : _disconnectGuardianGithub,
                  icon: const Icon(Icons.link_off),
                  label: const Text('إلغاء ربط GitHub'))
            else
              FilledButton.icon(
                  onPressed:
                      _guardianGithubBusy ? null : _connectGuardianGithub,
                  icon: const Icon(Icons.link),
                  label: const Text('ربط GitHub مرة واحدة')),
          ]),
        ),
      );

  Future<void> _loadNamedAiProviderSettings() async {
    if (_token.isEmpty) return;
    for (final providerName in const ['gemini', 'groq']) {
      try {
        final data = await _getJson('/v1/platform/ai-provider/' + providerName);
        final provider =
            Map<String, dynamic>.from(data['provider'] as Map? ?? {});
        if (!mounted) return;
        setState(() {
          _namedAiProviderConfigured[providerName] =
              provider['configured'] == true;
          final chatModel = (provider['chatModel'] ?? '').toString();
          final visionModel = (provider['visionModel'] ?? '').toString();
          if (providerName == 'gemini') {
            if (chatModel.isNotEmpty)
              _geminiChatModelController.text = chatModel;
            if (visionModel.isNotEmpty)
              _geminiVisionModelController.text = visionModel;
          } else {
            if (chatModel.isNotEmpty) _groqChatModelController.text = chatModel;
            if (visionModel.isNotEmpty)
              _groqVisionModelController.text = visionModel;
          }
        });
      } catch (error) {
        if (mounted) {
          setState(() => _namedAiProviderError =
              error.toString().replaceFirst('Exception: ', ''));
        }
      }
    }
  }

  Future<void> _saveNamedAiProviderSettings(String providerName) async {
    final apiKey = providerName == 'gemini'
        ? _geminiApiKeyController.text.trim()
        : _groqApiKeyController.text.trim();
    final chatModel = providerName == 'gemini'
        ? _geminiChatModelController.text.trim()
        : _groqChatModelController.text.trim();
    final visionModel = providerName == 'gemini'
        ? _geminiVisionModelController.text.trim()
        : _groqVisionModelController.text.trim();
    if (apiKey.length < 12 || chatModel.isEmpty || visionModel.isEmpty) {
      setState(() => _namedAiProviderError =
          'أدخل مفتاح المزود ومعرّفي نموذجي المحادثة والرؤية أولًا');
      return;
    }
    setState(() {
      _namedAiProviderSaving = true;
      _namedAiProviderError = '';
    });
    try {
      Future<http.Response> submit() => _httpClient
          .put(
            Uri.parse(_base + '/v1/platform/ai-provider/' + providerName),
            headers: _headers,
            body: jsonEncode({
              'apiKey': apiKey,
              'chatModel': chatModel,
              'visionModel': visionModel,
            }),
          )
          .timeout(const Duration(seconds: 25));
      var result = await submit();
      if (result.statusCode == 401 && await _refreshSession()) {
        result = await submit();
      }
      if (result.statusCode != 200) {
        throw Exception('تعذر حفظ إعداد ' +
            providerName +
            ' (' +
            result.statusCode.toString() +
            ')');
      }
      if (providerName == 'gemini') {
        _geminiApiKeyController.clear();
      } else {
        _groqApiKeyController.clear();
      }
      if (mounted) {
        setState(() => _namedAiProviderConfigured[providerName] = true);
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text('تم حفظ إعداد ' + providerName + ' مشفرًا')),
        );
      }
      await _loadNamedAiProviderSettings();
    } catch (error) {
      if (mounted) {
        setState(() => _namedAiProviderError =
            error.toString().replaceFirst('Exception: ', ''));
      }
    } finally {
      if (mounted) setState(() => _namedAiProviderSaving = false);
    }
  }

  Widget _namedAiProviderSettingsCard() => Card(
        child: Padding(
          padding: const EdgeInsets.all(16),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              const Text('مزودو BARQ Brain',
                  style: TextStyle(fontSize: 16, fontWeight: FontWeight.w800)),
              const SizedBox(height: 6),
              const Text(
                'Gemini هو المسار الأساسي للمحادثة وتحليل الصور. Groq اختياري للمحادثة وتحليل الصور فقط. تُشفّر المفاتيح على الخادم ولا تظهر كاملة داخل التطبيق.',
                style:
                    TextStyle(color: Colors.white60, fontSize: 12, height: 1.5),
              ),
              const SizedBox(height: 12),
              _namedAiProviderInputSection(
                title: 'Google Gemini',
                providerName: 'gemini',
                keyController: _geminiApiKeyController,
                chatController: _geminiChatModelController,
                visionController: _geminiVisionModelController,
              ),
              const Divider(height: 24),
              _namedAiProviderInputSection(
                title: 'Groq (احتياطي)',
                providerName: 'groq',
                keyController: _groqApiKeyController,
                chatController: _groqChatModelController,
                visionController: _groqVisionModelController,
              ),
              if (_namedAiProviderError.isNotEmpty)
                Padding(
                  padding: const EdgeInsets.only(top: 8),
                  child: Text(_namedAiProviderError,
                      style: const TextStyle(color: Colors.orangeAccent)),
                ),
            ],
          ),
        ),
      );

  Widget _namedAiProviderInputSection({
    required String title,
    required String providerName,
    required TextEditingController keyController,
    required TextEditingController chatController,
    required TextEditingController visionController,
  }) =>
      Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(children: [
            Expanded(
                child: Text(title,
                    style: const TextStyle(fontWeight: FontWeight.w700))),
            Text(
              _namedAiProviderConfigured[providerName] == true
                  ? 'مفتاح محفوظ'
                  : 'غير مهيأ',
              style: TextStyle(
                color: _namedAiProviderConfigured[providerName] == true
                    ? Colors.greenAccent
                    : Colors.white54,
              ),
            ),
          ]),
          const SizedBox(height: 8),
          TextField(
            controller: keyController,
            obscureText: true,
            enableSuggestions: false,
            autocorrect: false,
            decoration: const InputDecoration(labelText: 'مفتاح API'),
          ),
          const SizedBox(height: 8),
          TextField(
            controller: chatController,
            decoration:
                const InputDecoration(labelText: 'معرّف نموذج المحادثة'),
          ),
          const SizedBox(height: 8),
          TextField(
            controller: visionController,
            decoration:
                const InputDecoration(labelText: 'معرّف نموذج تحليل الصور'),
          ),
          const SizedBox(height: 8),
          FilledButton(
            onPressed: _namedAiProviderSaving
                ? null
                : () => _saveNamedAiProviderSettings(providerName),
            child: Text(_namedAiProviderSaving
                ? 'جارٍ الحفظ...'
                : 'حفظ إعداد ' + title),
          ),
        ],
      );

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
    final railwayManagement = Map<String, dynamic>.from(
      _platformConfiguration['railwayManagement'] as Map? ?? {},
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
    final railwayHealth = Map<String, dynamic>.from(
      _platformHealth['railway'] as Map? ?? {},
    );
    final deploymentHealth = Map<String, dynamic>.from(
      _platformHealth['deployment'] as Map? ?? {},
    );
    String healthLabel(dynamic status) {
      switch (status) {
        case 'healthy':
          return 'تم الفحص: تعمل';
        case 'unavailable':
        case 'down':
          return 'تعذر الاتصال: الخدمة متوقفة أو لا تستجيب';
        case 'degraded':
          return 'استجابة غير سليمة؛ يلزم فحص';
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
        if (_token.isNotEmpty) _guardianGithubSettingsCard(),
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
          metric('اتصال Railway', healthLabel(railwayHealth['status']),
              Icons.cloud_done_outlined),
          if ((railwayHealth['reason'] ?? '').toString().isNotEmpty)
            Text(
              'تفاصيل فحص Railway: ' + railwayHealth['reason'].toString(),
              style: const TextStyle(color: Colors.white54, fontSize: 10),
            ),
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
            'يُفحص اتصال Railway عبر طلب قراءة فقط إلى مسار الجاهزية. لا يتم تعديل النشر أو إعادة تشغيل الخدمة تلقائيًا.',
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
          const SizedBox(height: 12),
          const Text('إدارة Railway',
              style: TextStyle(fontSize: 16, fontWeight: FontWeight.w700)),
          metric(
              'بيانات مشروع Railway',
              railwayManagement['projectIdConfigured'] == true &&
                      railwayManagement['environmentIdConfigured'] == true &&
                      railwayManagement['serviceIdConfigured'] == true
                  ? 'مهيأة'
                  : 'غير مكتملة',
              Icons.cloud_outlined),
          metric(
              'صلاحية إدارة Railway',
              railwayManagement['apiTokenConfigured'] == true
                  ? 'متصلة'
                  : 'غير متصلة؛ يلزم رمز خادم',
              Icons.admin_panel_settings_outlined),
          metric(
              'فحص جاهزية Railway',
              configured(railwayManagement['readOnlyHealthProbeAvailable']),
              Icons.health_and_safety_outlined),
          metric(
              'سر التوقيع',
              configured(ownerAccess['signingSecretConfigured']),
              Icons.lock_outline),
        ],
        const SizedBox(height: 14),
        if (_token.isNotEmpty) _railwayConnectionCard(),
        if (_token.isNotEmpty) _railwayOperationsCard(),
        if (_token.isNotEmpty) _namedAiProviderSettingsCard(),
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
          onPressed: _overviewLoading
              ? null
              : () => _loadPlatformOverview(force: true),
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
                    : () => _loadPlatformGroups(page: _groupsPage, force: true),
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

  Future<void> _loadPlatformUsers({int page = 1, bool force = false}) async {
    final queryText = _usersSearchController.text.trim();
    final cacheKey = '$queryText|$page';
    if (!force &&
        _usersCacheKey == cacheKey &&
        _platformUsers.isNotEmpty &&
        isAdminCacheFresh(_lastUsersFetchAt, DateTime.now())) return;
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
      final query = Uri.encodeQueryComponent(queryText);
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
        _usersCacheKey = cacheKey;
        _lastUsersFetchAt = DateTime.now();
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
                    : () => _loadPlatformUsers(page: _usersPage, force: true),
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
      final response = await _httpClient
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
        _token = '';
        _refreshToken = '';
        _sessionId = '';
        _sessionRestored = false;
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
          final pendingProject =
              (item['projectKey'] ?? 'UNASSIGNED').toString();
          if (pendingProject != 'UNASSIGNED' &&
              pendingProject != workspaceProjectKey(_workspace)) {
            // Keep this draft until the owner returns to its original project.
            return false;
          }
          Future<http.Response> sendPendingTask() => _httpClient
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
                  'projectKey': item['projectKey'] ?? 'UNASSIGNED',
                  if (pendingProject != 'UNASSIGNED')
                    'projectPhase': item['projectPhase'] ?? 'غير محددة',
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
    final projectKey = workspaceProjectKey(_workspace);
    if (projectKey.isEmpty) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(content: Text('اختر المشروع الحالي أولًا')),
        );
      }
      return;
    }
    final idempotencyKey = DateTime.now().microsecondsSinceEpoch.toString() +
        '-' +
        Random.secure().nextInt(1 << 32).toString();
    final payload = {
      'title': cleanTitle,
      'description': description.trim(),
      'priority': 'normal',
      'projectKey': projectKey,
      'projectPhase': workspacePhaseValue(_workspace),
      'idempotencyKey': idempotencyKey,
    };
    String? deliveryIssue;
    if (_apiBase.isNotEmpty && _token.isNotEmpty) {
      try {
        Future<http.Response> send() => _httpClient
            .post(
              Uri.parse(_base + '/v1/tasks'),
              headers: {..._headers, 'X-Idempotency-Key': idempotencyKey},
              body: jsonEncode({
                'title': cleanTitle,
                'description': description.trim(),
                'priority': 'normal',
                'projectKey': projectKey,
                'projectPhase': workspacePhaseValue(_workspace),
              }),
            )
            .timeout(const Duration(seconds: 18));
        var response = await send();
        if (response.statusCode == 401 && await _refreshSession()) {
          response = await send();
        }
        if (response.statusCode >= 200 && response.statusCode < 300) {
          await _load();
          return;
        }
        deliveryIssue = 'HTTP ${response.statusCode}';
      } on TimeoutException {
        deliveryIssue = 'انتهت مهلة الاتصال بالخادم';
      } on http.ClientException {
        deliveryIssue = 'تعذر الوصول إلى خادم BARQ Admin';
      } catch (error) {
        deliveryIssue = error.toString().replaceFirst('Exception: ', '');
      }
    } else {
      deliveryIssue = 'لا توجد جلسة اتصال بالخادم';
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
            projectKey: projectKey,
            projectPhase: workspacePhaseValue(_workspace),
            nextAction: 'سيتم الإرسال عند عودة الاتصال',
          ),
          ..._tasks,
        ];
      });
      final issue = deliveryIssue;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(
            'لم يؤكد الخادم استلام المهمة ($issue). حُفظت محليًا وستُعاد محاولة إرسالها.',
          ),
        ),
      );
    }
  }

  Future<void> _decideApproval(String id, String status) async {
    try {
      final response = await _httpClient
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
        await _httpClient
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
    _sessionRestored = false;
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
    try {
      saved = await showDialog<bool>(
        context: context,
        barrierDismissible: false,
        builder: (dialogContext) => AlertDialog(
          backgroundColor: _surface,
          title: const Text('إعداد الاتصال الآمن'),
          content: SingleChildScrollView(
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                const Text(
                  'أدخل عنوان خادم الإدارة. ستستخدم رمز المالك الرئيسي لتسجيل الدخول.',
                ),
                const SizedBox(height: 16),
                TextField(
                  controller: baseController,
                  keyboardType: TextInputType.url,
                  autocorrect: false,
                  decoration: const InputDecoration(
                    labelText: 'عنوان خادم BARQ Admin',
                    hintText: 'https://example.com/admin',
                  ),
                ),
              ],
            ),
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.of(dialogContext).pop(false),
              child: const Text('إلغاء'),
            ),
            FilledButton(
              onPressed: () => Navigator.of(dialogContext).pop(true),
              child: const Text('حفظ الاتصال'),
            ),
          ],
        ),
      );
      if (!mounted || saved != true) return;
      final base = baseController.text.trim().replaceFirst(RegExp(r'/+$'), '');
      if (!isValidAdminApiBase(base)) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(
            content: Text('أدخل عنوان HTTPS صحيحًا لخادم الإدارة'),
          ),
        );
        return;
      }
      final prefs = await SharedPreferences.getInstance();
      if (base != _apiBase) _sessionRestored = false;
      await prefs.setString('barq_admin_api_base', base);
      // Let the dialog route finish its teardown before rebuilding the page
      // and starting network requests. This avoids overlapping route cleanup
      // with the page's inherited-widget dependents on older Android devices.
      await Future<void>.delayed(const Duration(milliseconds: 350));
      if (!mounted) return;
      await _load();
    } finally {
      baseController.dispose();
    }
  }

  Future<String> _requestImageAnalysis(
    Uint8List bytes,
    String mimeType,
    String prompt, {
    String provider = 'gemini',
  }) async {
    if (_apiBase.isEmpty || _token.isEmpty || !isValidAdminApiBase(_apiBase)) {
      throw Exception('أكمل إعداد اتصال HTTPS وجلسة المالك أولًا');
    }
    if (bytes.isEmpty || bytes.length > 4 * 1024 * 1024) {
      throw Exception('حجم الصورة يجب ألا يتجاوز 4 ميغابايت');
    }
    final response = await _httpClient
        .post(
          Uri.parse(_base + '/v1/brain/vision'),
          headers: _headers,
          body: jsonEncode({
            'prompt': prompt.trim().isEmpty
                ? 'حلل هذه الصورة واشرح ما يظهر فيها.'
                : prompt.trim(),
            'image': 'data:' + mimeType + ';base64,' + base64Encode(bytes),
            'provider': provider,
          }),
        )
        .timeout(const Duration(seconds: 190));
    dynamic data;
    try {
      data = jsonDecode(response.body);
    } on FormatException {
      throw Exception(
        'استجابة الخادم غير مفهومة؛ تحقق من اتصال Preview ثم أعد المحاولة',
      );
    }
    if (response.statusCode != 200) {
      final message = data is Map && data['error'] == 'ai_provider_vpn_required'
          ? 'تعذر اتصال خادم الإدارة بمزود Groq. اتصال VPN على الهاتف لا يغيّر اتصال الخادم؛ استخدم Gemini أو أعد المحاولة بعد توفير اتصال مناسب للخادم.'
          : data is Map && data['error'] == 'admin_ai_unavailable'
              ? 'خدمة الذكاء الاصطناعي غير مهيأة على الخادم بعد'
              : data is Map && data['error'] == 'vision_model_license_required'
                  ? 'تعذر تفعيل نموذج الرؤية على الخادم؛ راجع إعدادات مزود الذكاء الاصطناعي'
                  : data is Map && data['error'] == 'image_too_large'
                      ? 'الصورة أكبر من الحد المسموح'
                      : data is Map &&
                              data['error'] == 'invalid_image_or_prompt'
                          ? 'صيغة الصورة غير مدعومة أو لا يطابق محتواها نوعها؛ استخدم JPEG أو PNG أو WebP'
                          : data is Map &&
                                  data['error'] == 'vision_analysis_failed'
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

  Future<void> _loadBrainConversations({bool force = false}) async {
    if (!force &&
        _brainConversations.isNotEmpty &&
        isAdminCacheFresh(_lastBrainConversationsFetchAt, DateTime.now())) {
      return;
    }
    if (_token.isEmpty) {
      if (mounted)
        setState(() => _brainConversationsError =
            'سجّل الدخول بحساب المالك لعرض المحادثات');
      return;
    }
    setState(() {
      _brainConversationsLoading = true;
      _brainConversationsError = '';
    });
    try {
      final data = await _getJson('/v1/brain/conversations');
      if (!mounted) return;
      setState(() {
        _brainConversations = (data['conversations'] as List? ?? const [])
            .whereType<Map>()
            .map((item) => Map<String, dynamic>.from(item))
            .toList();
        _lastBrainConversationsFetchAt = DateTime.now();
      });
    } catch (error) {
      if (mounted)
        setState(() => _brainConversationsError =
            error.toString().replaceFirst('Exception: ', ''));
    } finally {
      if (mounted) setState(() => _brainConversationsLoading = false);
    }
  }

  Future<void> _openBrainConversation(Map<String, dynamic> conversation) async {
    final id = (conversation['id'] ?? '').toString();
    if (id.isEmpty) return;
    final cachedMessages = _brainMessageCache[id];
    setState(() {
      _activeBrainConversationId = id;
      _activeBrainConversationTitle =
          (conversation['title'] ?? 'محادثة BARQ Brain').toString();
      // Show the last in-memory snapshot immediately while refreshing it.
      _activeBrainMessages = cachedMessages == null
          ? []
          : List<Map<String, dynamic>>.from(cachedMessages);
      _brainChatImageBytes = null;
      _brainChatImageName = '';
      _brainChatLoadingHistory = cachedMessages == null;
      _tab = 12;
    });
    try {
      final data = await _getJson('/v1/brain/conversations/$id/messages');
      if (!mounted || _activeBrainConversationId != id) return;
      final messages =
          (data['messages'] as List? ?? const []).whereType<Map>().map((item) {
        final message = Map<String, dynamic>.from(item);
        return <String, dynamic>{
          'role': message['role'] ?? 'assistant',
          'content': (message['content'] ?? '').toString(),
          if (message['sources'] is List) 'sources': message['sources'],
        };
      }).toList();
      setState(() {
        _activeBrainMessages = messages;
        _rememberBrainMessages(id);
      });
    } catch (error) {
      if (mounted &&
          _activeBrainConversationId == id &&
          cachedMessages == null) {
        setState(() => _activeBrainMessages = [
              {
                'role': 'error',
                'content': error.toString().replaceFirst('Exception: ', ''),
              }
            ]);
      }
    } finally {
      if (mounted && _activeBrainConversationId == id) {
        setState(() => _brainChatLoadingHistory = false);
      }
    }
  }

  void _rememberBrainMessages(String id) {
    if (id.isEmpty) return;
    // Keep only text and source references; image bytes are deliberately not cached.
    _brainMessageCache[id] = _activeBrainMessages.map((message) {
      final cached = Map<String, dynamic>.from(message)..remove('imageBytes');
      return cached;
    }).toList(growable: false);
    while (_brainMessageCache.length > 5) {
      _brainMessageCache.remove(_brainMessageCache.keys.first);
    }
  }

  void _startNewBrainConversation() {
    setState(() {
      _activeBrainConversationId = null;
      _activeBrainConversationTitle = 'محادثة جديدة';
      _activeBrainMessages = [];
      _brainChatController.clear();
      _brainChatImageBytes = null;
      _brainChatImageName = '';
      _brainChatProvider = 'gemini';
      _brainChatSending = false;
      _tab = 12;
    });
  }

  Future<void> _pickBrainChatImage(
      {ImageSource source = ImageSource.gallery}) async {
    if (_brainChatSending) return;
    try {
      final file = await ImagePicker().pickImage(
        source: source,
        imageQuality: 82,
        maxWidth: 1920,
        maxHeight: 1920,
      );
      if (file == null) return;
      final bytes = await file.readAsBytes();
      final extension = file.name.toLowerCase().split('.').last;
      final mime = extension == 'png'
          ? 'image/png'
          : extension == 'webp'
              ? 'image/webp'
              : (extension == 'jpg' || extension == 'jpeg')
                  ? 'image/jpeg'
                  : '';
      if (mime.isEmpty) {
        if (mounted) {
          ScaffoldMessenger.of(context).showSnackBar(
            const SnackBar(content: Text('الصيغ المدعومة: JPG وPNG وWebP')),
          );
        }
        return;
      }
      if (bytes.isEmpty || bytes.length > 4 * 1024 * 1024) {
        if (mounted) {
          ScaffoldMessenger.of(context).showSnackBar(
            const SnackBar(
                content: Text('اختر صورة لا يتجاوز حجمها 4 ميغابايت')),
          );
        }
        return;
      }
      if (!mounted) return;
      setState(() {
        _brainChatImageBytes = bytes;
        _brainChatImageMime = mime;
        _brainChatImageName = file.name;
      });
    } catch (error) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text('تعذر اختيار الصورة: $error')),
      );
    }
  }

  Future<void> _showBrainImageSources() async {
    await showModalBottomSheet<void>(
      context: context,
      backgroundColor: _surface,
      builder: (sheetContext) => SafeArea(
        child: Padding(
          padding: const EdgeInsets.all(18),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              ListTile(
                leading: const Icon(Icons.photo_library_outlined, color: _blue),
                title: const Text('اختيار من المعرض'),
                onTap: () {
                  Navigator.pop(sheetContext);
                  _pickBrainChatImage();
                },
              ),
              ListTile(
                leading: const Icon(Icons.camera_alt_outlined, color: _blue),
                title: const Text('التقاط صورة بالكاميرا'),
                onTap: () {
                  Navigator.pop(sheetContext);
                  _pickBrainChatImage(source: ImageSource.camera);
                },
              ),
            ],
          ),
        ),
      ),
    );
  }

  void _scrollBrainChatToBottom() {
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!_brainChatScrollController.hasClients) return;
      _brainChatScrollController.animateTo(
        _brainChatScrollController.position.maxScrollExtent,
        duration: const Duration(milliseconds: 220),
        curve: Curves.easeOut,
      );
    });
  }

  Future<void> _sendBrainChatMessage([String? suggestedPrompt]) async {
    final typedPrompt = (suggestedPrompt ?? _brainChatController.text).trim();
    final imageBytes = _brainChatImageBytes;
    final imageMime = _brainChatImageMime;
    final imageName = _brainChatImageName;
    final prompt = typedPrompt.isEmpty && imageBytes != null
        ? 'حلل الصورة المرفقة واشرح العناصر المهمة والنصوص الظاهرة فيها.'
        : typedPrompt;
    if (prompt.isEmpty || _brainChatSending) return;
    _brainChatController.clear();
    setState(() {
      _activeBrainMessages.add({
        'role': 'user',
        'content': prompt,
        if (imageBytes != null) 'imageBytes': imageBytes,
        if (imageName.isNotEmpty) 'imageName': imageName,
      });
      _brainChatImageBytes = null;
      _brainChatImageName = '';
      _brainChatSending = true;
    });
    _scrollBrainChatToBottom();
    try {
      Future<http.Response> submit() => _httpClient
          .post(
            Uri.parse(_base + '/v1/brain/chat'),
            headers: _headers,
            body: jsonEncode({
              'message': prompt,
              'provider': _brainChatProvider,
              if (imageBytes != null)
                'image': 'data:$imageMime;base64,${base64Encode(imageBytes)}',
              if (_activeBrainConversationId != null)
                'conversationId': _activeBrainConversationId,
            }),
          )
          .timeout(const Duration(seconds: 190));
      var response = await submit();
      if (response.statusCode == 401 && await _refreshSession()) {
        response = await submit();
      }
      final data = Map<String, dynamic>.from(jsonDecode(response.body) as Map);
      final returnedConversationId = (data['conversationId'] ?? '').toString();
      if (returnedConversationId.isNotEmpty && mounted) {
        setState(() => _activeBrainConversationId = returnedConversationId);
      }
      if (response.statusCode != 200) {
        throw Exception(
          (data['error'] ?? 'تعذر الحصول على رد BARQ Brain').toString() +
              ((data['requestId'] ?? '').toString().isEmpty
                  ? ''
                  : ' · رقم التشخيص: ${data['requestId']}'),
        );
      }
      final id = (data['conversationId'] ?? '').toString();
      if (id.isEmpty) throw Exception('لم يُرجع الخادم رقم المحادثة');
      final content = (data['answer'] ?? '').toString();
      final sources = data['sources'];
      if (!mounted) return;
      final assistantMessage = <String, dynamic>{
        'role': 'assistant',
        'content': content,
        if (sources is List) 'sources': sources,
        if (data['execution'] is Map)
          'execution': Map<String, dynamic>.from(data['execution'] as Map),
      };
      setState(() {
        _activeBrainConversationId = id;
        if (_activeBrainConversationTitle == 'محادثة جديدة') {
          _activeBrainConversationTitle =
              prompt.length > 52 ? '${prompt.substring(0, 52)}…' : prompt;
        }
        _activeBrainMessages.add(assistantMessage);
        _rememberBrainMessages(id);
        _lastBrainConversationsFetchAt = null;
      });
      _scrollBrainChatToBottom();
      if (assistantMessage['execution'] is Map) {
        await _refreshBrainExecution(assistantMessage);
      }
      await _loadBrainConversations(force: true);
    } catch (error) {
      if (mounted) {
        setState(() => _activeBrainMessages.add({
              'role': 'error',
              'content': error.toString().replaceFirst('Exception: ', ''),
            }));
      }
    } finally {
      if (mounted) setState(() => _brainChatSending = false);
    }
  }

  Future<Map<String, dynamic>> _postBrainExecution(
    String path,
    Map<String, dynamic> body, {
    Duration timeout = const Duration(seconds: 95),
  }) async {
    Future<http.Response> submit() => _httpClient
        .post(
          Uri.parse(_base + path),
          headers: _headers,
          body: jsonEncode(body),
        )
        .timeout(timeout);
    var response = await submit();
    if (response.statusCode == 401 && await _refreshSession()) {
      response = await submit();
    }
    final decoded = response.body.isEmpty
        ? <String, dynamic>{}
        : Map<String, dynamic>.from(jsonDecode(response.body) as Map);
    if (response.statusCode < 200 || response.statusCode >= 300) {
      throw Exception(
          (decoded['error'] ?? 'تعذر تنفيذ خطوة BARQ Brain').toString());
    }
    return decoded;
  }

  Future<void> _refreshBrainExecution(Map<String, dynamic> message) async {
    final execution = message['execution'];
    if (execution is! Map) return;
    final runId = (execution['runId'] ?? '').toString();
    if (runId.isEmpty) return;
    final data = await _getJson('/v1/brain/execution/runs/$runId');
    if (!mounted || data['run'] is! Map) return;
    setState(() {
      message['executionRun'] = Map<String, dynamic>.from(data['run'] as Map);
    });
  }

  Future<void> _runBrainExecutionStep(
    Map<String, dynamic> message,
    String stepId,
    String tool,
    Map<String, dynamic> args,
  ) async {
    if (message['executionBusy'] == true) return;
    final runId = ((message['execution'] as Map?)?['runId'] ?? '').toString();
    if (runId.isEmpty) return;
    setState(() => message['executionBusy'] = true);
    try {
      await _postBrainExecution(
        '/v1/brain/execution/runs/$runId/steps/$stepId/execute',
        {'tool': tool, 'args': args},
      );
      await _refreshBrainExecution(message);
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(content: Text('تم تسجيل نتيجة الخطوة والتحقق منها')),
        );
      }
    } catch (error) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
              content: Text(error.toString().replaceFirst('Exception: ', ''))),
        );
      }
      await _refreshBrainExecution(message);
    } finally {
      if (mounted) setState(() => message['executionBusy'] = false);
    }
  }

  Future<void> _runGuardianWriteTest(
    Map<String, dynamic> message,
    String stepId, {
    required bool verifyOnly,
  }) async {
    if (message['executionBusy'] == true) return;
    final runId = ((message['execution'] as Map?)?['runId'] ?? '').toString();
    if (runId.isEmpty) return;
    setState(() => message['executionBusy'] = true);
    try {
      if (verifyOnly) {
        await _postBrainExecution(
          '/v1/brain/execution/runs/$runId/steps/$stepId/execute',
          {
            'tool': 'github.verify_write_test',
            'args': const <String, dynamic>{}
          },
        );
      } else {
        Map<String, dynamic>? approval;
        final run = message['executionRun'] as Map? ?? const {};
        final existingApprovals = (run['approvals'] as List? ?? const []);
        for (final item in existingApprovals) {
          if (item is Map &&
              item['stepId'] == stepId &&
              item['status'] == 'pending') {
            approval = Map<String, dynamic>.from(item);
            break;
          }
        }
        if (approval == null) {
          final requested = await _postBrainExecution(
            '/v1/brain/execution/runs/$runId/steps/$stepId/approval',
            const <String, dynamic>{},
          );
          approval = Map<String, dynamic>.from(requested['approval'] as Map);
        }
        final stepText =
            (approval['stepText'] ?? 'إنشاء فرع الاختبار والملف وDraft PR فقط')
                .toString();
        final confirmed = await showDialog<bool>(
          context: context,
          barrierDismissible: false,
          builder: (dialogContext) => AlertDialog(
            title: const Text('موافقة كتابة GitHub'),
            content: Text(
                '$stepText\n\nسيُنشأ الفرع test/guardian-write-check-2026-12-10 والملف BARQ_GUARDIAN_WRITE_TEST.md ثم Draft PR.'
                ' لن يحدث دمج أو نشر.'),
            actions: [
              TextButton(
                  onPressed: () => Navigator.pop(dialogContext, false),
                  child: const Text('رفض')),
              FilledButton(
                  onPressed: () => Navigator.pop(dialogContext, true),
                  child: const Text('أوافق على هذه الكتابة فقط')),
            ],
          ),
        );
        await _postBrainExecution(
          '/v1/brain/execution/approvals/${approval['id']}',
          {'approve': confirmed == true, 'stepHash': approval['stepHash']},
        );
        if (confirmed != true) {
          await _refreshBrainExecution(message);
          return;
        }
        await _postBrainExecution(
          '/v1/brain/execution/runs/$runId/steps/$stepId/execute',
          {'tool': 'github.write_test', 'args': const <String, dynamic>{}},
        );
      }
      await _refreshBrainExecution(message);
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
              content: Text(verifyOnly
                  ? 'اكتمل فحص أدلة GitHub'
                  : 'اكتمل إجراء الكتابة المحدود؛ راجع الأدلة')),
        );
      }
    } catch (error) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
              content: Text(error.toString().replaceFirst('Exception: ', ''))),
        );
      }
      await _refreshBrainExecution(message);
    } finally {
      if (mounted) setState(() => message['executionBusy'] = false);
    }
  }

  Future<void> _proposeBrainExecutionPatch(
    Map<String, dynamic> message,
    String stepId,
  ) async {
    if (_brainDiagnoses.isEmpty && !_brainDiagnosesLoading) {
      await _loadBrainDiagnoses();
    }
    final execution = message['execution'] as Map? ?? const {};
    final projectScope = (execution['projectScope'] ?? 'BARQ_ADMIN').toString();
    if (projectScope == 'BOTH') {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(
              content: Text(
                  'قسّم طلب المشروعين إلى خطتين منفصلتين حتى لا تختلط ملفات BARQ وBARQ Admin')),
        );
      }
      return;
    }
    final expectedProject = projectScope == 'BARQ' ? 'BARQ' : 'BARQ Admin';
    Map<String, dynamic>? diagnosis;
    for (final item in _brainDiagnoses) {
      if (item['project_key'] == expectedProject &&
          ['diagnosed', 'repair_proposed'].contains(item['status'])) {
        diagnosis = item;
        break;
      }
    }
    if (diagnosis == null) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(
            content: Text('أنشئ تشخيصًا موثقًا أولًا من قسم تشخيص BARQ Brain')),
      );
      setState(() => _tab = 10);
      return;
    }
    await _runBrainExecutionStep(
      message,
      stepId,
      'edit.propose',
      {'diagnosisId': diagnosis['id'].toString()},
    );
  }

  Future<void> _decideBrainPatch(
    Map<String, dynamic> message,
    Map<String, dynamic> proposal,
    bool approve,
  ) async {
    final proposalId = (proposal['id'] ?? '').toString();
    final proposalHash = (proposal['proposalHash'] ?? '').toString();
    if (proposalId.isEmpty || proposalHash.isEmpty) return;
    try {
      await _postBrainExecution(
        '/v1/brain/execution/patch-proposals/$proposalId/decision',
        {'approve': approve, 'proposalHash': proposalHash},
      );
      await _refreshBrainExecution(message);
    } catch (error) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
              content: Text(error.toString().replaceFirst('Exception: ', ''))),
        );
      }
    }
  }

  Future<void> _applyBrainPatch(
    Map<String, dynamic> message,
    Map<String, dynamic> proposal,
  ) async {
    final proposalId = (proposal['id'] ?? '').toString();
    final proposalHash = (proposal['proposalHash'] ?? '').toString();
    if (proposalId.isEmpty || proposalHash.isEmpty) return;
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        title: const Text('تأكيد تطبيق الإصلاح'),
        content: const Text(
          'سيُنشئ BARQ Brain فرع إصلاح ويرفع التعديل إلى طلب مراجعة Draft في GitHub. لن يدمج التعديل ولن ينشره على الإنتاج.',
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(dialogContext, false),
            child: const Text('إلغاء'),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(dialogContext, true),
            child: const Text('أوافق على إنشاء طلب المراجعة'),
          ),
        ],
      ),
    );
    if (confirmed != true) return;
    try {
      final result = await _postBrainExecution(
        '/v1/brain/execution/patch-proposals/$proposalId/apply',
        {'proposalHash': proposalHash},
      );
      await _refreshBrainExecution(message);
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
              content: Text(
                  'تم إنشاء طلب مراجعة Draft رقم ${result['pullRequestNumber']}')),
        );
      }
    } catch (error) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
              content: Text(error.toString().replaceFirst('Exception: ', ''))),
        );
      }
      await _refreshBrainExecution(message);
    }
  }

  Widget _brainExecutionCard(Map<String, dynamic> message) {
    final execution = message['execution'];
    if (execution is! Map) return const SizedBox.shrink();
    final runId = (execution['runId'] ?? '').toString();
    final planId = (execution['planId'] ?? '').toString();
    final run = message['executionRun'] is Map
        ? Map<String, dynamic>.from(message['executionRun'] as Map)
        : <String, dynamic>{};
    final rawSteps =
        (run['steps'] as List?) ?? (execution['steps'] as List?) ?? const [];
    final steps = rawSteps
        .whereType<Map>()
        .map((step) => Map<String, dynamic>.from(step))
        .toList();
    final proposals = (run['patchProposals'] as List? ?? const [])
        .whereType<Map>()
        .map((item) => Map<String, dynamic>.from(item))
        .toList();
    final busy = message['executionBusy'] == true;
    String statusLabel(String value) => switch (value) {
          'completed' => 'مكتمل بدليل',
          'failed' => 'فشل',
          'blocked' => 'موقوف',
          'in_progress' => 'قيد التنفيذ',
          _ => 'بانتظار التنفيذ',
        };
    return Card(
      margin: const EdgeInsets.only(top: 12),
      color: const Color(0xFF18263B),
      child: Padding(
        padding: const EdgeInsets.all(12),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            const Row(children: [
              Icon(Icons.account_tree_outlined, color: _blue, size: 19),
              SizedBox(width: 7),
              Expanded(
                  child: Text('خطة BARQ Brain التنفيذية',
                      style: TextStyle(fontWeight: FontWeight.w800))),
            ]),
            const SizedBox(height: 5),
            Text('معرّف الخطة: ${planId.isEmpty ? 'غير متاح' : planId}',
                style: const TextStyle(color: Colors.white60, fontSize: 10)),
            Text('معرّف التشغيل: ${runId.isEmpty ? 'غير متاح' : runId}',
                style: const TextStyle(color: Colors.white60, fontSize: 10)),
            if (execution['status'] == 'unavailable')
              const Text('تعذر حفظ خطة التنفيذ؛ لم يبدأ أي تعديل.'),
            ...steps.map((step) {
              final stepId = (step['id'] ?? '').toString();
              final kind = (step['kind'] ?? '').toString();
              final status = (step['status'] ?? 'pending').toString();
              final title = (step['title'] ?? '').toString();
              final canRun = status == 'pending' || status == 'failed';
              return Padding(
                padding: const EdgeInsets.only(top: 9),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text('$stepId · $title',
                        style: const TextStyle(
                            fontSize: 12, fontWeight: FontWeight.w600)),
                    Text(
                        '${statusLabel(status)} · ${step['risk'] ?? 'غير محدد'}',
                        style: const TextStyle(
                            color: Colors.white54, fontSize: 10)),
                    if (canRun &&
                        !busy &&
                        kind == 'read' &&
                        title.contains('صلاحيات GitHub'))
                      TextButton.icon(
                        onPressed: () => _runBrainExecutionStep(message, stepId,
                            'github.inspect_write_test', const {}),
                        icon: const Icon(Icons.fact_check_outlined, size: 17),
                        label:
                            const Text('افحص الفرع الأساسي وتوفر فرع الاختبار'),
                      ),
                    if (canRun &&
                        !busy &&
                        kind == 'read' &&
                        !title.contains('صلاحيات GitHub'))
                      Wrap(spacing: 6, children: [
                        if ((execution['projectScope'] ?? 'BARQ_ADMIN') !=
                            'BARQ')
                          TextButton(
                            onPressed: () => _runBrainExecutionStep(
                                message,
                                stepId,
                                'inspect.list_files',
                                {'path': 'admin'}),
                            child: const Text('افحص ملفات Admin'),
                          ),
                        if ((execution['projectScope'] ?? 'BARQ_ADMIN') !=
                            'BARQ_ADMIN')
                          TextButton(
                            onPressed: () => _runBrainExecutionStep(
                                message,
                                stepId,
                                'inspect.list_files',
                                {'path': 'android'}),
                            child: const Text('افحص ملفات BARQ'),
                          ),
                      ]),
                    if (canRun &&
                        !busy &&
                        kind == 'github_write_test' &&
                        step['risk'] == 'high')
                      TextButton.icon(
                        onPressed: () => _runGuardianWriteTest(message, stepId,
                            verifyOnly: false),
                        icon: const Icon(Icons.lock_open_outlined, size: 17),
                        label: const Text(
                            'اطلب الموافقة ونفّذ اختبار الكتابة المحدود'),
                      ),
                    if (canRun &&
                        !busy &&
                        kind == 'test' &&
                        title.contains('التحقق من الفرع'))
                      TextButton.icon(
                        onPressed: () => _runGuardianWriteTest(message, stepId,
                            verifyOnly: true),
                        icon: const Icon(Icons.verified_outlined, size: 17),
                        label: const Text('تحقق من الفرع والملف وDraft PR'),
                      ),
                    if (canRun &&
                        !busy &&
                        kind == 'test' &&
                        !title.contains('التحقق من الفرع'))
                      TextButton.icon(
                        onPressed: () => _runBrainExecutionStep(
                            message, stepId, 'test.unit', const {}),
                        icon: const Icon(Icons.science_outlined, size: 17),
                        label: const Text('تحقق من اختبارات GitHub'),
                      ),
                    if (canRun && !busy && kind == 'edit')
                      TextButton.icon(
                        onPressed: () =>
                            _proposeBrainExecutionPatch(message, stepId),
                        icon: const Icon(Icons.build_outlined, size: 17),
                        label: const Text('أنشئ مقترح إصلاح للمراجعة'),
                      ),
                    if (step['requiresApproval'] == true &&
                        status != 'completed')
                      const Text('هذه الخطوة تتطلب موافقة المالك قبل التنفيذ.',
                          style: TextStyle(color: _gold, fontSize: 11)),
                  ],
                ),
              );
            }),
            if (busy) const LinearProgressIndicator(minHeight: 2),
            if (proposals.isNotEmpty) ...[
              const Divider(color: Colors.white24, height: 22),
              const Text('مقترحات الإصلاح المحفوظة',
                  style: TextStyle(fontWeight: FontWeight.w800)),
              ...proposals.map((proposal) {
                final files =
                    (proposal['proposal'] as Map?)?['files'] as List? ??
                        const [];
                final decision =
                    (proposal['decisionStatus'] ?? 'pending').toString();
                return Padding(
                  padding: const EdgeInsets.only(top: 8),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                          'الحالة: $decision · ${proposal['proposalHash'] ?? ''}',
                          style: const TextStyle(
                              color: Colors.white60, fontSize: 10)),
                      ...files.whereType<Map>().map((file) {
                        final content = (file['content'] ?? '').toString();
                        return Padding(
                          padding: const EdgeInsets.only(top: 5),
                          child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                Text((file['path'] ?? '').toString(),
                                    style: const TextStyle(
                                        color: _blue,
                                        fontWeight: FontWeight.w700)),
                                SelectableText(
                                    content.length > 1200
                                        ? '${content.substring(0, 1200)}…'
                                        : content,
                                    style: const TextStyle(
                                        fontSize: 10, height: 1.4)),
                              ]),
                        );
                      }),
                      if (decision == 'pending')
                        Wrap(spacing: 6, children: [
                          FilledButton(
                            onPressed: () =>
                                _decideBrainPatch(message, proposal, true),
                            child: const Text('أوافق على هذا المقترح'),
                          ),
                          TextButton(
                            onPressed: () =>
                                _decideBrainPatch(message, proposal, false),
                            child: const Text('أرفض'),
                          ),
                        ]),
                      if (decision == 'approved')
                        FilledButton.icon(
                          onPressed: () => _applyBrainPatch(message, proposal),
                          icon: const Icon(Icons.call_made, size: 17),
                          label: const Text('طبّق وافتح طلب مراجعة Draft'),
                        ),
                      if (decision == 'applied')
                        SelectableText(
                            'طلب المراجعة: ${proposal['pullRequestUrl'] ?? ''}',
                            style: const TextStyle(color: _blue, fontSize: 11)),
                      if (decision == 'failed')
                        Text(
                            'تعذر التطبيق: ${proposal['failureCode'] ?? 'خطأ غير محدد'}',
                            style: const TextStyle(
                                color: Color(0xFFFFA0A0), fontSize: 11)),
                    ],
                  ),
                );
              }),
            ],
          ],
        ),
      ),
    );
  }

  Widget _brainConversationsView() => ListView(
        padding: const EdgeInsets.fromLTRB(16, 14, 16, 110),
        children: [
          Row(
            children: [
              const Expanded(
                child: Text('محادثات BARQ Brain',
                    style:
                        TextStyle(fontSize: 21, fontWeight: FontWeight.w800)),
              ),
              IconButton(
                tooltip: 'تحديث المحادثات',
                onPressed:
                    _brainConversationsLoading ? null : _loadBrainConversations,
                icon: const Icon(Icons.refresh),
              ),
            ],
          ),
          const Text(
            'كل محادثة مستقلة، ويمكنك الرجوع إليها ومتابعة الحديث من حيث توقفت.',
            style: TextStyle(color: Colors.white60, fontSize: 12, height: 1.5),
          ),
          const SizedBox(height: 14),
          FilledButton.icon(
            onPressed: _token.isEmpty ? null : _startNewBrainConversation,
            icon: const Icon(Icons.add_comment_outlined),
            label: const Text('محادثة جديدة'),
            style: FilledButton.styleFrom(
              minimumSize: const Size.fromHeight(50),
              alignment: Alignment.center,
            ),
          ),
          const SizedBox(height: 14),
          if (_brainConversationsLoading) const LinearProgressIndicator(),
          if (_brainConversationsError.isNotEmpty)
            _emptyState('تعذر تحميل المحادثات', _brainConversationsError),
          if (_token.isEmpty)
            _emptyState('يلزم تسجيل الدخول',
                'اتصل بخادم الإدارة وسجّل الدخول بحساب المالك'),
          if (_brainConversations.isEmpty &&
              !_brainConversationsLoading &&
              _brainConversationsError.isEmpty &&
              _token.isNotEmpty)
            _emptyState('لا توجد محادثات بعد',
                'اضغط «محادثة جديدة» وابدأ الحديث مع BARQ Brain'),
          ..._brainConversations.map((conversation) {
            final title =
                (conversation['title'] ?? 'محادثة BARQ Brain').toString();
            final updated =
                (conversation['updated_at'] ?? conversation['created_at'] ?? '')
                    .toString();
            return Card(
              margin: const EdgeInsets.only(bottom: 9),
              child: ListTile(
                leading: const CircleAvatar(
                  backgroundColor: Color(0x332785FF),
                  child: Icon(Icons.auto_awesome, color: _blue),
                ),
                title: Text(title,
                    maxLines: 2,
                    overflow: TextOverflow.ellipsis,
                    style: const TextStyle(fontWeight: FontWeight.w700)),
                subtitle: Text(updated.isEmpty ? 'محادثة محفوظة' : updated,
                    maxLines: 1, overflow: TextOverflow.ellipsis),
                trailing: const Icon(Icons.chevron_left),
                onTap: () => _openBrainConversation(conversation),
              ),
            );
          }),
        ],
      );

  Widget _brainChatView() => Column(
        children: [
          Container(
            padding: const EdgeInsets.fromLTRB(8, 10, 8, 12),
            decoration: const BoxDecoration(
              border: Border(bottom: BorderSide(color: Color(0x223F506B))),
            ),
            child: Row(
              children: [
                IconButton(
                  tooltip: 'العودة إلى المحادثات',
                  onPressed: () {
                    setState(() => _tab = 1);
                    _loadBrainConversations();
                  },
                  icon: const Icon(Icons.arrow_forward),
                ),
                const CircleAvatar(
                  radius: 17,
                  backgroundColor: Color(0x332785FF),
                  child: Icon(Icons.auto_awesome, color: _blue, size: 18),
                ),
                const SizedBox(width: 9),
                Expanded(
                  child: Text(_activeBrainConversationTitle,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: const TextStyle(fontWeight: FontWeight.w700)),
                ),
                IconButton(
                  tooltip: 'محادثة جديدة',
                  onPressed:
                      _brainChatSending ? null : _startNewBrainConversation,
                  icon: const Icon(Icons.add_comment_outlined),
                ),
              ],
            ),
          ),
          Expanded(
            child: _brainChatLoadingHistory
                ? const Center(child: CircularProgressIndicator())
                : _activeBrainMessages.isEmpty
                    ? ListView(
                        controller: _brainChatScrollController,
                        padding: const EdgeInsets.all(18),
                        children: [
                          const SizedBox(height: 22),
                          const CircleAvatar(
                            radius: 30,
                            backgroundColor: Color(0x332785FF),
                            child: Icon(Icons.auto_awesome,
                                color: _blue, size: 30),
                          ),
                          const SizedBox(height: 16),
                          const Text('كيف أقدر أساعدك؟',
                              textAlign: TextAlign.center,
                              style: TextStyle(
                                  fontSize: 21, fontWeight: FontWeight.w800)),
                          const SizedBox(height: 8),
                          const Text(
                            'اكتب ما تريد من BARQ Brain؛ سيحلل طلبك ويرد عليك، ويمكنه اقتراح الخطوات التالية.',
                            textAlign: TextAlign.center,
                            style:
                                TextStyle(color: Colors.white60, height: 1.5),
                          ),
                          const SizedBox(height: 22),
                          _suggestionChip(
                              'حلّل مشكلة تقنية واقترح إصلاحًا آمنًا'),
                          _suggestionChip('افحص حالة BARQ Admin والخدمات'),
                          _suggestionChip('راجع فكرة ميزة جديدة في BARQ'),
                        ],
                      )
                    : ListView.builder(
                        controller: _brainChatScrollController,
                        // Keep the composer focused while the Android IME opens; dismiss only via system back.
                        keyboardDismissBehavior:
                            ScrollViewKeyboardDismissBehavior.manual,
                        physics: const BouncingScrollPhysics(
                          parent: AlwaysScrollableScrollPhysics(),
                        ),
                        padding: const EdgeInsets.fromLTRB(8, 14, 8, 20),
                        itemCount: _activeBrainMessages.length +
                            (_brainChatSending ? 1 : 0),
                        itemBuilder: (context, index) {
                          if (_brainChatSending &&
                              index == _activeBrainMessages.length) {
                            return const Padding(
                              padding: EdgeInsets.symmetric(vertical: 12),
                              child: Row(children: [
                                SizedBox(
                                    width: 17,
                                    height: 17,
                                    child: CircularProgressIndicator(
                                        strokeWidth: 2)),
                                SizedBox(width: 10),
                                Text('BARQ Brain يكتب الرد…',
                                    style: TextStyle(
                                        color: Colors.white60, fontSize: 12)),
                              ]),
                            );
                          }
                          final item = _activeBrainMessages[index];
                          final role = (item['role'] ?? 'assistant').toString();
                          final isOwner = role == 'user';
                          final isError = role == 'error';
                          return Align(
                            alignment: isOwner
                                ? Alignment.centerRight
                                : Alignment.centerLeft,
                            child: Container(
                              constraints: BoxConstraints(
                                maxWidth: MediaQuery.of(context).size.width *
                                    (isOwner ? .80 : .80),
                              ),
                              margin: const EdgeInsets.only(bottom: 14),
                              padding: const EdgeInsets.symmetric(
                                horizontal: 16,
                                vertical: 15,
                              ),
                              decoration: BoxDecoration(
                                color: isError
                                    ? const Color(0x33FF7777)
                                    : isOwner
                                        ? _blue.withValues(alpha: .18)
                                        : _surface,
                                borderRadius: BorderRadius.circular(18),
                                border: Border.all(
                                  color: isError
                                      ? const Color(0x66FF7777)
                                      : isOwner
                                          ? _blue.withValues(alpha: .35)
                                          : Colors.white10,
                                ),
                              ),
                              child: Directionality(
                                textDirection: TextDirection.rtl,
                                child: Column(
                                  crossAxisAlignment: CrossAxisAlignment.start,
                                  mainAxisSize: MainAxisSize.min,
                                  children: [
                                    if (item['imageBytes'] is Uint8List) ...[
                                      ClipRRect(
                                        borderRadius: BorderRadius.circular(12),
                                        child: Image.memory(
                                          item['imageBytes'] as Uint8List,
                                          width: 220,
                                          height: 170,
                                          fit: BoxFit.cover,
                                        ),
                                      ),
                                      if ((item['imageName'] ?? '')
                                          .toString()
                                          .isNotEmpty)
                                        Padding(
                                          padding:
                                              const EdgeInsets.only(top: 5),
                                          child: Text(
                                            'صورة مرفقة • ${item['imageName']}',
                                            style: const TextStyle(
                                              color: Colors.white54,
                                              fontSize: 10,
                                            ),
                                          ),
                                        ),
                                      const SizedBox(height: 8),
                                    ],
                                    SelectionArea(
                                      child: MarkdownBody(
                                        data:
                                            (item['content'] ?? '').toString(),
                                        selectable: false,
                                        onTapLink: (text, href, title) {
                                          final uri = href == null
                                              ? null
                                              : Uri.tryParse(href);
                                          if (uri != null &&
                                              (uri.scheme == 'https' ||
                                                  uri.scheme == 'http') &&
                                              uri.host.isNotEmpty &&
                                              uri.userInfo.isEmpty) {
                                            unawaited(launchUrl(
                                              uri,
                                              mode: LaunchMode
                                                  .externalApplication,
                                            ));
                                          }
                                        },
                                        styleSheet: MarkdownStyleSheet(
                                          p: TextStyle(
                                            height: 1.65,
                                            fontSize: 14,
                                            color: isError
                                                ? const Color(0xFFFFA0A0)
                                                : Colors.white,
                                          ),
                                          h1: const TextStyle(
                                            fontSize: 20,
                                            fontWeight: FontWeight.w800,
                                            color: Colors.white,
                                          ),
                                          h2: const TextStyle(
                                            fontSize: 18,
                                            fontWeight: FontWeight.w700,
                                            color: Colors.white,
                                          ),
                                          h3: const TextStyle(
                                            fontSize: 16,
                                            fontWeight: FontWeight.w700,
                                            color: Colors.white,
                                          ),
                                          code: const TextStyle(
                                            fontFamily: 'monospace',
                                            fontSize: 12,
                                            color: Color(0xFFFFD78A),
                                            backgroundColor: Color(0xFF101827),
                                          ),
                                          codeblockDecoration: BoxDecoration(
                                            color: const Color(0xFF101827),
                                            borderRadius:
                                                BorderRadius.circular(10),
                                            border: Border.all(
                                                color: Colors.white12),
                                          ),
                                          blockquoteDecoration:
                                              const BoxDecoration(
                                            border: Border(
                                              right: BorderSide(
                                                color: _gold,
                                                width: 3,
                                              ),
                                            ),
                                          ),
                                          listBullet: const TextStyle(
                                            color: _gold,
                                            fontSize: 14,
                                          ),
                                          a: const TextStyle(
                                            color: Color(0xFF80B8FF),
                                            decoration:
                                                TextDecoration.underline,
                                          ),
                                        ),
                                      ),
                                    ),
                                    if (!isOwner && !isError)
                                      Align(
                                        alignment:
                                            AlignmentDirectional.centerEnd,
                                        child: IconButton(
                                          tooltip: 'نسخ الرد كاملًا',
                                          visualDensity: VisualDensity.compact,
                                          constraints: const BoxConstraints(
                                            minWidth: 36,
                                            minHeight: 36,
                                          ),
                                          onPressed: () async {
                                            await Clipboard.setData(
                                              ClipboardData(
                                                text: (item['content'] ?? '')
                                                    .toString(),
                                              ),
                                            );
                                            if (!context.mounted) return;
                                            ScaffoldMessenger.of(context)
                                                .showSnackBar(
                                              const SnackBar(
                                                content:
                                                    Text('تم نسخ الرد كاملًا'),
                                                duration: Duration(seconds: 2),
                                              ),
                                            );
                                          },
                                          icon: const Icon(
                                            Icons.copy_rounded,
                                            size: 17,
                                            color: Colors.white54,
                                          ),
                                        ),
                                      ),
                                    if (item['execution'] is Map)
                                      _brainExecutionCard(item),
                                  ],
                                ),
                              ),
                            ),
                          );
                        },
                      ),
          ),
          // Keep this slot mounted while the keyboard opens. Removing the
          // conditional Padding shifted the composer into the same element
          // position/type and could remount its TextField, dropping IME focus.
          Visibility(
            visible: MediaQuery.viewInsetsOf(context).bottom == 0 &&
                _activeBrainMessages.isNotEmpty &&
                !_brainChatSending,
            maintainState: true,
            maintainAnimation: true,
            maintainSize: false,
            child: Padding(
              padding: const EdgeInsets.fromLTRB(12, 0, 12, 6),
              child: Wrap(
                spacing: 7,
                runSpacing: 6,
                children: [
                  ActionChip(
                    visualDensity: VisualDensity.compact,
                    materialTapTargetSize: MaterialTapTargetSize.shrinkWrap,
                    padding: const EdgeInsets.symmetric(horizontal: 7),
                    label:
                        const Text('وضّح أكثر', style: TextStyle(fontSize: 12)),
                    onPressed: () => _sendBrainChatMessage(
                        'وضّح إجابتك السابقة بمزيد من التفاصيل.'),
                  ),
                  ActionChip(
                    visualDensity: VisualDensity.compact,
                    materialTapTargetSize: MaterialTapTargetSize.shrinkWrap,
                    padding: const EdgeInsets.symmetric(horizontal: 7),
                    label: const Text('ما الخطوة التالية؟',
                        style: TextStyle(fontSize: 12)),
                    onPressed: () =>
                        _sendBrainChatMessage('ما الخطوة التالية المقترحة؟'),
                  ),
                ],
              ),
            ),
          ),
          Padding(
            padding: const EdgeInsets.fromLTRB(10, 5, 10, 6),
            child: Container(
              padding: const EdgeInsets.fromLTRB(11, 5, 11, 5),
              decoration: BoxDecoration(
                color: const Color(0xFF202B42),
                borderRadius: BorderRadius.circular(25),
                border: Border.all(color: Colors.white12),
                boxShadow: const [
                  BoxShadow(
                    color: Color(0x33000000),
                    blurRadius: 14,
                    offset: Offset(0, 4),
                  ),
                ],
              ),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  if (_brainChatImageBytes != null) ...[
                    Row(
                      children: [
                        ClipRRect(
                          borderRadius: BorderRadius.circular(10),
                          child: Image.memory(
                            _brainChatImageBytes!,
                            width: 58,
                            height: 58,
                            fit: BoxFit.cover,
                          ),
                        ),
                        const SizedBox(width: 10),
                        Expanded(
                          child: Text(
                            _brainChatImageName.isEmpty
                                ? 'صورة جاهزة للإرسال'
                                : _brainChatImageName,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: const TextStyle(
                              color: Colors.white70,
                              fontSize: 12,
                            ),
                          ),
                        ),
                        IconButton(
                          tooltip: 'إزالة الصورة',
                          visualDensity: VisualDensity.compact,
                          onPressed: _brainChatSending
                              ? null
                              : () => setState(() {
                                    _brainChatImageBytes = null;
                                    _brainChatImageName = '';
                                  }),
                          icon: const Icon(Icons.close, size: 19),
                        ),
                      ],
                    ),
                    const Divider(color: Colors.white12, height: 14),
                  ],
                  TextField(
                    controller: _brainChatController,
                    focusNode: _brainChatFocusNode,
                    minLines: 1,
                    maxLines: 3,
                    keyboardType: TextInputType.multiline,
                    textInputAction: TextInputAction.newline,
                    textDirection: TextDirection.rtl,
                    textAlign: TextAlign.start,
                    scrollPadding: const EdgeInsets.only(bottom: 32),
                    decoration: const InputDecoration(
                      hintText: 'اكتب رسالة إلى BARQ Brain…',
                      hintStyle: TextStyle(color: Colors.white54),
                      filled: false,
                      border: InputBorder.none,
                      enabledBorder: InputBorder.none,
                      focusedBorder: InputBorder.none,
                      contentPadding: EdgeInsets.symmetric(vertical: 4),
                      isDense: true,
                    ),
                  ),
                  const SizedBox(height: 5),
                  Row(
                    children: [
                      IconButton(
                        tooltip: 'إرفاق صورة',
                        visualDensity: VisualDensity.compact,
                        onPressed:
                            _brainChatSending ? null : _showBrainImageSources,
                        icon: const Icon(Icons.add_photo_alternate_outlined),
                        color: _blue,
                      ),
                      const SizedBox(width: 3),
                      DropdownButtonHideUnderline(
                        child: DropdownButton<String>(
                          value: _brainChatProvider,
                          isDense: true,
                          iconSize: 17,
                          style: const TextStyle(
                            color: Colors.white70,
                            fontSize: 11,
                          ),
                          dropdownColor: _surface,
                          items: const [
                            DropdownMenuItem(
                              value: 'gemini',
                              child: Text('Gemini الأساسي'),
                            ),
                            DropdownMenuItem(
                              value: 'groq',
                              child: Text('Groq الاختياري'),
                            ),
                          ],
                          onChanged: _brainChatSending
                              ? null
                              : (value) {
                                  if (value != null) {
                                    setState(() => _brainChatProvider = value);
                                  }
                                },
                        ),
                      ),
                      const Spacer(),
                      IconButton.filled(
                        tooltip: 'إرسال الرسالة',
                        onPressed:
                            _brainChatSending ? null : _sendBrainChatMessage,
                        icon: _brainChatSending
                            ? const SizedBox(
                                width: 18,
                                height: 18,
                                child: CircularProgressIndicator(
                                  strokeWidth: 2,
                                  color: Colors.white,
                                ),
                              )
                            : const Icon(Icons.arrow_upward_rounded),
                        style: IconButton.styleFrom(
                          backgroundColor: _blue,
                          disabledBackgroundColor: _blue.withValues(alpha: .35),
                          minimumSize: const Size(42, 42),
                        ),
                      ),
                    ],
                  ),
                ],
              ),
            ),
          ),
        ],
      );

  Widget _suggestionChip(String prompt) => Padding(
        padding: const EdgeInsets.only(bottom: 9),
        child: ActionChip(
          avatar: const Icon(Icons.auto_awesome, size: 16),
          label: Text(prompt),
          onPressed:
              _brainChatSending ? null : () => _sendBrainChatMessage(prompt),
        ),
      );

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
    final taskCards = <Map<String, dynamic>>[];
    var sending = false;
    var selectedAiProvider = 'gemini';
    String? lastPrompt;

    if (conversationId != null && conversationId.isNotEmpty) {
      try {
        final history = await _getJson(
          '/v1/brain/conversations/$conversationId/messages',
        );
        for (final item in (history['messages'] as List? ?? const [])) {
          if (item is Map) {
            final content = (item['content'] ?? '').toString();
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

    if (conversationId != null && conversationId.isNotEmpty) {
      try {
        final taskHistory = await _getJson(
          '/v1/brain/conversations/$conversationId/tasks',
        );
        taskCards.addAll(
          (taskHistory['tasks'] as List? ?? const [])
              .whereType<Map>()
              .map((item) => Map<String, dynamic>.from(item)),
        );
      } catch (_) {
        // Keep the conversation readable if task-card refresh is temporarily unavailable.
      }
    }

    await showDialog<void>(
      context: context,
      barrierDismissible: false,
      builder: (dialogContext) => StatefulBuilder(
        builder: (dialogContext, setDialogState) {
          // Async chat requests can finish after the dialog is dismissed.
          // Never call the StatefulBuilder setter after its route is disposed.
          void updateDialogState(VoidCallback update) {
            if (dialogContext.mounted) setDialogState(update);
          }

          Future<void> sendMessage([String? retryPrompt]) async {
            final prompt = (retryPrompt ?? controller.text).trim();
            if (prompt.isEmpty || sending) return;
            lastPrompt = prompt;
            if (retryPrompt == null) controller.clear();
            updateDialogState(() {
              if (retryPrompt == null) {
                messages.add({'role': 'user', 'content': prompt});
              }
              sending = true;
            });
            try {
              Future<http.Response> submit() => _httpClient
                  .post(
                    Uri.parse(_base + '/v1/brain/chat'),
                    headers: _headers,
                    body: jsonEncode({
                      'message': prompt,
                      'provider': selectedAiProvider,
                      if (conversationId != null)
                        'conversationId': conversationId,
                    }),
                  )
                  .timeout(const Duration(seconds: 190));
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
                  (data['error'] ?? 'تعذر الحصول على رد المساعد').toString() +
                      ((data['requestId'] ?? '').toString().isEmpty
                          ? ''
                          : ' · رقم التشخيص: ' + data['requestId'].toString()),
                );
              }
              if (conversationId == null || conversationId!.isEmpty) {
                throw Exception('لم يُرجع الخادم رقم المحادثة');
              }
              final answer = (data['answer'] ?? '').toString();
              updateDialogState(() {
                messages.add({'role': 'assistant', 'content': answer});
              });
            } catch (error) {
              updateDialogState(() {
                messages.add({
                  'role': 'error',
                  'content': error.toString().replaceFirst('Exception: ', ''),
                });
              });
            } finally {
              updateDialogState(() => sending = false);
            }
          }

          Future<void> sendTask() async {
            final prompt = controller.text.trim();
            if (prompt.isEmpty || sending) return;
            controller.clear();
            updateDialogState(() => sending = true);
            final idempotencyKey =
                '${DateTime.now().microsecondsSinceEpoch}-${Random.secure().nextInt(1 << 32)}';
            try {
              if (conversationId == null || conversationId!.isEmpty) {
                final conversationResponse = await _httpClient
                    .post(
                      Uri.parse(_base + '/v1/brain/conversations'),
                      headers: _headers,
                      body: jsonEncode({}),
                    )
                    .timeout(const Duration(seconds: 18));
                final conversationData = Map<String, dynamic>.from(
                  jsonDecode(conversationResponse.body) as Map,
                );
                if (conversationResponse.statusCode < 200 ||
                    conversationResponse.statusCode >= 300) {
                  throw Exception(
                    (conversationData['error'] ?? 'تعذر بدء محادثة BARQ Brain')
                        .toString(),
                  );
                }
                conversationId =
                    (conversationData['conversationId'] ?? '').toString();
                if (conversationId == null || conversationId!.isEmpty) {
                  throw Exception('لم يُرجع الخادم رقم المحادثة');
                }
                await prefs.setString(
                  'barq_admin_brain_conversation_id',
                  conversationId!,
                );
              }
              Future<http.Response> submitTask() => _httpClient
                  .post(
                    Uri.parse(_base + '/v1/tasks'),
                    headers: {
                      ..._headers,
                      'X-Idempotency-Key': idempotencyKey,
                    },
                    body: jsonEncode({
                      'title': prompt.length > 180
                          ? prompt.substring(0, 180)
                          : prompt,
                      'description': prompt,
                      'priority': 'normal',
                      'conversationId': conversationId,
                    }),
                  )
                  .timeout(const Duration(seconds: 18));
              var response = await submitTask();
              if (response.statusCode == 401 && await _refreshSession()) {
                response = await submitTask();
              }
              final data = Map<String, dynamic>.from(
                jsonDecode(response.body) as Map,
              );
              if (response.statusCode < 200 || response.statusCode >= 300) {
                throw Exception(
                  (data['error'] ?? 'تعذر إرسال المهمة إلى BARQ Brain')
                      .toString(),
                );
              }
              final task = data['task'];
              if (task is! Map) throw Exception('لم يُرجع الخادم بطاقة المهمة');
              updateDialogState(() {
                taskCards.add(Map<String, dynamic>.from(task));
              });
            } catch (error) {
              updateDialogState(() {
                messages.add({
                  'role': 'error',
                  'content': error.toString().replaceFirst('Exception: ', ''),
                });
              });
            } finally {
              updateDialogState(() => sending = false);
            }
          }

          Future<void> refreshTaskCards() async {
            if (conversationId == null || conversationId!.isEmpty) return;
            try {
              final latest = await _getJson(
                '/v1/brain/conversations/$conversationId/tasks',
              );
              updateDialogState(() {
                taskCards
                  ..clear()
                  ..addAll(
                    (latest['tasks'] as List? ?? const [])
                        .whereType<Map>()
                        .map((item) => Map<String, dynamic>.from(item)),
                  );
              });
            } catch (_) {}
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
                        IconButton(
                          tooltip: 'تحديث بطاقات المهام',
                          onPressed: sending ? null : refreshTaskCards,
                          icon: const Icon(Icons.refresh),
                        ),
                        TextButton(
                          onPressed: sending
                              ? null
                              : () async {
                                  conversationId = null;
                                  taskCards.clear();
                                  messages.clear();
                                  await prefs.remove(
                                      'barq_admin_brain_conversation_id');
                                  updateDialogState(() {});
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
                      child: messages.isEmpty && taskCards.isEmpty
                          ? const Center(
                              child: Text(
                                'ابدأ بسؤالي عن برق أو اطلب مني مراجعة مشكلة أو بناء ميزة. يمكنك أيضًا إرسال مهمة لي لتظهر هنا كبطاقة واحدة مع حالتها وتقدمها.',
                                textAlign: TextAlign.center,
                              ),
                            )
                          : ListView.builder(
                              itemCount: messages.length + taskCards.length,
                              itemBuilder: (context, index) {
                                if (index >= messages.length) {
                                  final task =
                                      taskCards[index - messages.length];
                                  final status =
                                      (task['status'] ?? 'queued').toString();
                                  final statusLabel = switch (status) {
                                    'queued' => 'في الانتظار',
                                    'running' => 'قيد التنفيذ',
                                    'paused' => 'متوقفة مؤقتًا',
                                    'needs_approval' => 'بانتظار موافقتك',
                                    'failed' => 'تعذّر التنفيذ',
                                    'completed' => 'مكتملة',
                                    'cancelled' => 'أُلغيت',
                                    _ => status,
                                  };
                                  final checkpoint =
                                      (task['checkpoint_version'] ?? 0)
                                          .toString();
                                  final nextAction =
                                      (task['next_action'] ?? '').toString();
                                  var resultText = '';
                                  final resultJson =
                                      (task['result_json'] ?? '').toString();
                                  if (resultJson.isNotEmpty) {
                                    try {
                                      final result = jsonDecode(resultJson);
                                      if (result is Map) {
                                        resultText =
                                            (result['answer'] ?? '').toString();
                                      }
                                    } catch (_) {}
                                  }
                                  return Align(
                                    alignment: Alignment.centerRight,
                                    child: Container(
                                      constraints:
                                          const BoxConstraints(maxWidth: 520),
                                      margin: const EdgeInsets.symmetric(
                                          vertical: 7),
                                      padding: const EdgeInsets.all(14),
                                      decoration: BoxDecoration(
                                        color: _blue.withValues(alpha: .12),
                                        border: Border.all(
                                          color: _blue.withValues(alpha: .45),
                                        ),
                                        borderRadius: BorderRadius.circular(16),
                                      ),
                                      child: Column(
                                        crossAxisAlignment:
                                            CrossAxisAlignment.start,
                                        children: [
                                          Row(
                                            children: [
                                              const Icon(Icons.task_alt,
                                                  color: _blue),
                                              const SizedBox(width: 8),
                                              const Expanded(
                                                child: Text(
                                                  'مهمة BARQ Brain',
                                                  style: TextStyle(
                                                    fontWeight: FontWeight.bold,
                                                  ),
                                                ),
                                              ),
                                              Text(
                                                statusLabel,
                                                style: const TextStyle(
                                                  fontSize: 12,
                                                  fontWeight: FontWeight.w600,
                                                ),
                                              ),
                                            ],
                                          ),
                                          const SizedBox(height: 8),
                                          Text(
                                            (task['title'] ?? 'مهمة جديدة')
                                                .toString(),
                                            style: const TextStyle(
                                              fontWeight: FontWeight.w600,
                                            ),
                                          ),
                                          if (nextAction.isNotEmpty) ...[
                                            const SizedBox(height: 6),
                                            Text('الخطوة التالية: $nextAction'),
                                          ],
                                          const SizedBox(height: 6),
                                          Text(
                                            'نقاط التقدم: $checkpoint',
                                            style: const TextStyle(
                                              fontSize: 12,
                                              color: Colors.white60,
                                            ),
                                          ),
                                          if (resultText.isNotEmpty) ...[
                                            const Divider(height: 18),
                                            const Text(
                                              'رد BARQ Brain:',
                                              style: TextStyle(
                                                fontWeight: FontWeight.bold,
                                              ),
                                            ),
                                            const SizedBox(height: 5),
                                            SelectableText(resultText),
                                          ],
                                          Align(
                                            alignment: Alignment.centerLeft,
                                            child: TextButton.icon(
                                              onPressed: refreshTaskCards,
                                              icon: const Icon(Icons.refresh,
                                                  size: 16),
                                              label: const Text('تحديث الحالة'),
                                            ),
                                          ),
                                        ],
                                      ),
                                    ),
                                  );
                                }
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
                                    child: Column(
                                      crossAxisAlignment:
                                          CrossAxisAlignment.start,
                                      children: [
                                        SelectableText(item['content'] ?? ''),
                                        if (isError &&
                                            (item['content'] ?? '').contains(
                                                'ai_provider_vpn_required')) ...[
                                          const SizedBox(height: 10),
                                          const Row(
                                            children: [
                                              Icon(Icons.vpn_lock,
                                                  color: Colors.orangeAccent,
                                                  size: 18),
                                              SizedBox(width: 7),
                                              Expanded(
                                                child: Text(
                                                  'اتصال خادم الإدارة بـGroq غير متاح. VPN الهاتف وحده لا يغيّر اتصال الخادم؛ يلزم مسار VPN على Railway. سيبقى Gemini وبقية التطبيق متاحين.',
                                                  style: TextStyle(
                                                      color:
                                                          Colors.orangeAccent,
                                                      fontSize: 12),
                                                ),
                                              ),
                                            ],
                                          ),
                                          const SizedBox(height: 8),
                                          OutlinedButton.icon(
                                            onPressed: sending ||
                                                    lastPrompt == null
                                                ? null
                                                : () => sendMessage(lastPrompt),
                                            icon: const Icon(Icons.refresh,
                                                size: 16),
                                            label: const Text(
                                                'إعادة المحاولة بعد تجهيز اتصال الخادم'),
                                          ),
                                        ],
                                      ],
                                    ),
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
                    DropdownButtonFormField<String>(
                      initialValue: selectedAiProvider,
                      decoration: const InputDecoration(
                        labelText: 'مزود BARQ Brain لهذه الرسالة',
                      ),
                      items: const [
                        DropdownMenuItem(
                          value: 'gemini',
                          child: Text('Gemini — الأساسي (دون VPN)'),
                        ),
                        DropdownMenuItem(
                          value: 'groq',
                          child: Text('Groq — اختياري (قد يحتاج VPN للخادم)'),
                        ),
                      ],
                      onChanged: sending
                          ? null
                          : (value) {
                              if (value != null) {
                                updateDialogState(
                                    () => selectedAiProvider = value);
                              }
                            },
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
                    Row(
                      children: [
                        Expanded(
                          child: FilledButton.icon(
                            onPressed: sending ? null : sendMessage,
                            icon: const Icon(Icons.send),
                            label: const Text('إرسال رسالة'),
                          ),
                        ),
                        const SizedBox(width: 8),
                        Expanded(
                          child: OutlinedButton.icon(
                            onPressed: sending ? null : sendTask,
                            icon: const Icon(Icons.add_task),
                            label: const Text('إرسال كمهمة'),
                          ),
                        ),
                      ],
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
    String selectedVisionProvider = 'gemini';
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
                    const SizedBox(height: 12),
                    DropdownButtonFormField<String>(
                      initialValue: selectedVisionProvider,
                      decoration: const InputDecoration(
                        labelText: 'مزود تحليل الصورة',
                      ),
                      items: const [
                        DropdownMenuItem(
                          value: 'gemini',
                          child: Text('Gemini — الأساسي (دون VPN)'),
                        ),
                        DropdownMenuItem(
                          value: 'groq',
                          child: Text('Groq — اختياري (اتصال الخادم)'),
                        ),
                      ],
                      onChanged: busy
                          ? null
                          : (value) {
                              if (value != null) {
                                setSheetState(
                                    () => selectedVisionProvider = value);
                              }
                            },
                    ),
                    const SizedBox(height: 6),
                    const Text(
                      'يُستخدم Gemini تلقائيًا. اختر Groq فقط عند الحاجة؛ وإذا تعذر اتصال الخادم به فسيبقى Gemini وبقية التطبيق متاحين.',
                      style: TextStyle(color: Colors.white54, fontSize: 11),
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
                                  provider: selectedVisionProvider,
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
    if (assistant) {
      await _showBrainChat();
      return;
    }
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
    return PopScope(
      canPop: _tab == 0,
      onPopInvokedWithResult: (didPop, result) {
        if (didPop || !mounted) return;
        if (_tab == 12) {
          setState(() => _tab = 1);
          _loadBrainConversations();
        } else if (_tab != 0) {
          setState(() => _tab = 0);
        }
      },
      child: Scaffold(
        appBar: _tab == 12
            ? null
            : AppBar(
                title: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    const Text(
                      'BARQ Admin',
                      style: TextStyle(
                        fontWeight: FontWeight.w800,
                        letterSpacing: .2,
                      ),
                    ),
                    Text(
                      _connectionMessage,
                      style: TextStyle(
                        fontSize: 11,
                        color:
                            _online ? const Color(0xFF6DD6A4) : Colors.white60,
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
        resizeToAvoidBottomInset: true,
        body: RefreshIndicator(
          onRefresh: _load,
          child: _loading && _tasks.isEmpty
              ? const Center(child: CircularProgressIndicator())
              : IndexedStack(
                  index: _tab,
                  children: [
                    _dashboard(),
                    _brainConversationsView(),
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
                    SafeArea(child: _brainChatView()),
                    _tasksView(),
                  ],
                ),
        ),
        floatingActionButton: _tab == 1
            ? FloatingActionButton.extended(
                onPressed: _token.isEmpty ? null : _startNewBrainConversation,
                icon: const Icon(Icons.add_comment_outlined),
                label: const Text('محادثة جديدة'),
              )
            : _tab == 13
                ? FloatingActionButton.extended(
                    onPressed: () => _showCreateTask(),
                    icon: const Icon(Icons.add),
                    label: const Text('مهمة جديدة'),
                  )
                : _tab == 0
                    ? FloatingActionButton.extended(
                        onPressed: () {
                          setState(() => _tab = 1);
                          _loadBrainConversations();
                        },
                        icon: const Icon(Icons.chat_bubble_outline),
                        label: const Text('محادثات BARQ Brain'),
                      )
                    : null,
        bottomNavigationBar: (_tab == 12 || _tab == 13)
            ? null
            : NavigationBar(
                selectedIndex: _tab < 7 ? _tab : 0,
                onDestinationSelected: (value) {
                  setState(() => _tab = value);
                  if (value == 1) _loadBrainConversations();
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
                  NavigationDestination(
                    icon: Icon(Icons.chat_bubble_outline),
                    label: 'المحادثات',
                  ),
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
      final response = await _httpClient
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
      final response = await _httpClient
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
      await _httpClient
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
      final response = await _httpClient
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
      final response = await _httpClient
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
      final response = await _httpClient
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
                    'نطاق العمل الحالي: المرحلة السادسة لإدارة منصة برق، وتشمل صفحة المستخدمين والمجموعات، مع جميع اختبارات ومعايير المعرفة المتبقية من المرحلة الخامسة. BARQ Brain هو المساعد والحارس نفسه، بهوية واحدة؛ يعمل على فهم المشروعين وفهرسة المتطلبات والقرارات والبنية والكود والواجهات والاختبارات، ويُظهر المصادر وما لم تتم تغطيته بعد. BARQ هو المنتج، وSPARK ميزة القصص فقط، وBARQ Admin تطبيق الإدارة المستقل. لا دمج أو نشر أو تغيير إنتاج أو إجراء تدميري دون موافقة محددة. يعتمد دخول المالك على رمز رئيسي يتحقق منه الخادم، مع جلسة مستقلة وآمنة لكل جهاز.',
                    style: TextStyle(
                      fontSize: 12,
                      height: 1.5,
                      color: Colors.white70,
                    ),
                  ),
                ),
                const SizedBox(height: 12),
                FilledButton.icon(
                  onPressed: () {
                    setState(() => _tab = 1);
                    _loadBrainConversations();
                  },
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
              onPressed: () => setState(() => _tab = 13),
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

  Future<void> _loginWithMasterCode() async {
    final code = _masterCodeController.text.trim();
    if (!isValidAdminApiBase(_apiBase)) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('عنوان خادم الإدارة غير مضبوط بعد')),
      );
      return;
    }
    if (!isValidMasterOwnerCode(code)) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('أدخل رمز المالك الصحيح')),
      );
      return;
    }
    if (_masterLoginBusy) return;
    setState(() => _masterLoginBusy = true);
    try {
      final response = await _httpClient
          .post(
            Uri.parse(_base + '/v1/auth/master-login'),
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
              ? 'محاولات كثيرة؛ انتظر قليلًا ثم حاول مجددًا'
              : 'تعذر التحقق من رمز المالك',
        );
      }
      _token = (data['accessToken'] ?? '').toString();
      _refreshToken = (data['refreshToken'] ?? '').toString();
      _sessionId = (data['sessionId'] ?? '').toString();
      if (_token.isEmpty || _refreshToken.isEmpty || _sessionId.isEmpty) {
        throw Exception('استجابة الخادم غير مكتملة');
      }
      await _secure.write(key: 'barq_admin_owner_token', value: _token);
      await _secure.write(
          key: 'barq_admin_refresh_token', value: _refreshToken);
      await _secure.write(key: 'barq_admin_session_id', value: _sessionId);
      _masterCodeController.clear();
      await _load();
    } catch (error) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
              content: Text(error.toString().replaceFirst('Exception: ', ''))),
        );
      }
    } finally {
      if (mounted) setState(() => _masterLoginBusy = false);
    }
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
                'دخول مالك BARQ Admin',
                textAlign: TextAlign.center,
                style: TextStyle(fontSize: 17, fontWeight: FontWeight.bold),
              ),
              const SizedBox(height: 7),
              const Text(
                'أدخل رمز المالك الرئيسي. يمكنك استخدام الرمز نفسه على أجهزتك الموثوقة.',
                textAlign: TextAlign.center,
                style: TextStyle(color: Colors.white70, height: 1.4),
              ),
              const SizedBox(height: 14),
              TextField(
                controller: _masterCodeController,
                obscureText: true,
                autocorrect: false,
                enableSuggestions: false,
                decoration: const InputDecoration(
                  labelText: 'رمز المالك الرئيسي',
                  prefixIcon: Icon(Icons.key_outlined),
                ),
              ),
              const SizedBox(height: 10),
              FilledButton.icon(
                onPressed: _masterLoginBusy
                    ? null
                    : (_apiBase.isEmpty ? _showSettings : _loginWithMasterCode),
                icon: const Icon(Icons.lock_open),
                label: Text(
                  _masterLoginBusy
                      ? 'جارٍ التحقق…'
                      : (_apiBase.isEmpty ? 'إعداد الاتصال' : 'دخول آمن'),
                ),
              ),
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
                                      final response = await _httpClient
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
                final response = await _httpClient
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

  Future<void> _changeWorkspacePosition() async {
    if (_token.isEmpty) return;
    var selectedProject = workspaceProjectKey(_workspace);
    if (selectedProject != 'BARQ_ADMIN') selectedProject = 'BARQ';
    final phaseController = TextEditingController(
        text: workspacePhaseLabel(_workspace) == 'لم تُحدد المرحلة'
            ? ''
            : workspacePhaseLabel(_workspace));
    try {
      final selection = await showDialog<Map<String, String>>(
        context: context,
        builder: (dialogContext) => StatefulBuilder(
          builder: (dialogContext, setDialogState) => AlertDialog(
            backgroundColor: _surface,
            title: const Text('تغيير مساحة العمل'),
            content: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                DropdownButtonFormField<String>(
                  initialValue: selectedProject,
                  decoration: const InputDecoration(labelText: 'المشروع'),
                  items: const [
                    DropdownMenuItem(value: 'BARQ', child: Text('برق — BARQ')),
                    DropdownMenuItem(
                      value: 'BARQ_ADMIN',
                      child: Text('BARQ Admin'),
                    ),
                  ],
                  onChanged: (value) {
                    if (value != null) {
                      setDialogState(() {
                        selectedProject = value;
                        // Never carry a phase number from one product roadmap to the other.
                        phaseController.clear();
                      });
                    }
                  },
                ),
                const SizedBox(height: 12),
                TextField(
                  controller: phaseController,
                  decoration: const InputDecoration(
                    labelText: 'المرحلة الحالية',
                    hintText: 'مثال: Phase 9 أو Stage 12',
                  ),
                ),
                const SizedBox(height: 8),
                const Text(
                  'اكتب رقم/اسم المرحلة التابعة لهذا المشروع فقط. عند التبديل لا تُنقل مرحلة المشروع السابق.',
                  style: TextStyle(color: Colors.white60, fontSize: 12),
                ),
              ],
            ),
            actions: [
              TextButton(
                onPressed: () => Navigator.of(dialogContext).pop(),
                child: const Text('إلغاء'),
              ),
              FilledButton(
                onPressed: () => Navigator.of(dialogContext).pop({
                  'project': selectedProject,
                  'phase': phaseController.text.trim().isEmpty
                      ? 'غير محددة'
                      : phaseController.text.trim(),
                }),
                child: const Text('حفظ'),
              ),
            ],
          ),
        ),
      );
      if (!mounted || selection == null) return;
      final version = _workspace['version'];
      if (version is! num) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(
              content: Text('تعذر قراءة إصدار مساحة العمل؛ حدّث البيانات')),
        );
        return;
      }
      final response = await _httpClient
          .patch(
            Uri.parse(_base + '/v1/workspace'),
            headers: _headers,
            body: jsonEncode({
              'expectedVersion': version.toInt(),
              'currentProject': selection['project'],
              'currentPhase': selection['phase'],
            }),
          )
          .timeout(const Duration(seconds: 18));
      if (response.statusCode >= 200 && response.statusCode < 300) {
        await _load();
      } else if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
              content:
                  Text('تعذر حفظ مساحة العمل: HTTP ${response.statusCode}')),
        );
      }
    } catch (_) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(content: Text('تعذر الاتصال لحفظ مساحة العمل')),
        );
      }
    } finally {
      phaseController.dispose();
    }
  }

  Widget _workspaceCard() {
    final project = workspaceProjectKey(_workspace);
    final phase = workspacePhaseLabel(_workspace);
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
              IconButton(
                tooltip: 'تغيير المشروع والمرحلة',
                onPressed: _token.isEmpty ? null : _changeWorkspacePosition,
                icon: const Icon(Icons.edit_outlined, color: _gold),
              ),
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
          Row(children: [
            IconButton(
                onPressed: () => setState(() => _tab = 0),
                icon: const Icon(Icons.arrow_forward)),
            const Expanded(
                child: Text('سجل المهام ونقاط التقدم',
                    style:
                        TextStyle(fontSize: 19, fontWeight: FontWeight.bold))),
          ]),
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

  Future<void> _assignTaskToCurrentProject(AdminTask task) async {
    final projectKey = workspaceProjectKey(_workspace);
    if (projectKey.isEmpty ||
        task.projectKey != 'UNASSIGNED' ||
        _token.isEmpty) {
      return;
    }
    try {
      final response = await _httpClient
          .patch(
            Uri.parse(_base + '/v1/tasks/' + task.id + '/project'),
            headers: _headers,
            body: jsonEncode({'projectKey': projectKey}),
          )
          .timeout(const Duration(seconds: 18));
      if (response.statusCode >= 200 && response.statusCode < 300) {
        await _load();
        return;
      }
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
              content: Text('تعذر إسناد المهمة: HTTP ${response.statusCode}')),
        );
      }
    } catch (_) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(content: Text('تعذر الاتصال لإسناد المهمة')),
        );
      }
    }
  }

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
            const SizedBox(height: 7),
            Text(
              (task.projectKey == 'BARQ'
                      ? 'المشروع: برق'
                      : task.projectKey == 'BARQ_ADMIN'
                          ? 'المشروع: BARQ Admin'
                          : 'المشروع: غير محدد — يلزم الإسناد') +
                  ' • المرحلة: ' +
                  task.projectPhase,
              style: const TextStyle(color: Colors.white54, fontSize: 11),
            ),
            if (task.projectKey == 'UNASSIGNED' && !local) ...[
              const SizedBox(height: 7),
              Align(
                alignment: AlignmentDirectional.centerStart,
                child: TextButton.icon(
                  onPressed: () => _assignTaskToCurrentProject(task),
                  icon: const Icon(Icons.drive_file_move_outline, size: 16),
                  label: const Text('إسناد للمشروع المحدد'),
                ),
              ),
            ],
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
                      const SizedBox(height: 7),
                      Text(
                        approval.projectKey == 'BARQ'
                            ? 'المشروع: برق'
                            : approval.projectKey == 'BARQ_ADMIN'
                                ? 'المشروع: BARQ Admin'
                                : 'المشروع: غير محدد',
                        style: const TextStyle(
                            color: Colors.white54, fontSize: 11),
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
      Future<http.Response> submit() => _httpClient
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
            _emptyState('يلزم تسجيل الدخول', 'أدخل رمز المالك لعرض التشخيصات'),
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
                        const SizedBox(height: 10),
                        SizedBox(
                          width: double.infinity,
                          child: OutlinedButton.icon(
                            onPressed: _guardianRepairBusy.contains(
                                    (diagnosis['id'] ?? '').toString())
                                ? null
                                : () =>
                                    _proposeAndReviewGuardianRepair(diagnosis),
                            icon: const Icon(Icons.auto_fix_high),
                            label: Text(_guardianRepairBusy.contains(
                                    (diagnosis['id'] ?? '').toString())
                                ? 'الحارس يعمل…'
                                : 'اقترح إصلاحًا آمنًا للمراجعة'),
                          ),
                        ),
                        if ((diagnosis['branch_name'] ?? '')
                            .toString()
                            .startsWith('barq-brain/repair/'))
                          TextButton.icon(
                            onPressed: _guardianRepairBusy.contains(
                                    (diagnosis['id'] ?? '').toString())
                                ? null
                                : () => _verifyGuardianRepair(diagnosis),
                            icon: const Icon(Icons.verified_outlined),
                            label: const Text('تحقق من CI للفرع المحفوظ'),
                          ),
                        if (_guardianRepairStates[
                                (diagnosis['id'] ?? '').toString()] !=
                            null) ...[
                          Builder(builder: (context) {
                            final repairState = _guardianRepairStates[
                                (diagnosis['id'] ?? '').toString()]!;
                            final execution = repairState['execution'] as Map?;
                            final verification =
                                repairState['verification'] as Map?;
                            return Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                Text(
                                    'بصمة المقترح: ${repairState['proposalHash']}',
                                    style: const TextStyle(
                                        color: Colors.white54, fontSize: 10)),
                                if (execution != null)
                                  Text(
                                    'Commit: ${execution['commitSha'] ?? '—'} • الفرع: ${execution['branch'] ?? '—'}',
                                    style: const TextStyle(
                                        color: Colors.white70, fontSize: 11),
                                  ),
                                if (execution?['pullRequest'] is Map)
                                  TextButton(
                                    onPressed: () {
                                      final url = (execution?['pullRequest']
                                              as Map)['url']
                                          ?.toString();
                                      if (url != null && url.isNotEmpty) {
                                        launchUrl(Uri.parse(url),
                                            mode:
                                                LaunchMode.externalApplication);
                                      }
                                    },
                                    child: Text(
                                        'فتح طلب المراجعة #${(execution?['pullRequest'] as Map)['number']}'),
                                  ),
                                if (verification != null)
                                  Text(
                                    verification['ok'] == true
                                        ? 'نتيجة CI: ناجح على Commit الإصلاح'
                                        : 'نتيجة CI: ${verification['reasonCode'] ?? 'قيد الانتظار'}',
                                    style: const TextStyle(
                                        color: Colors.white70, fontSize: 11),
                                  ),
                                if (execution != null)
                                  TextButton.icon(
                                    onPressed: _guardianRepairBusy.contains(
                                            (diagnosis['id'] ?? '').toString())
                                        ? null
                                        : () =>
                                            _verifyGuardianRepair(diagnosis),
                                    icon: const Icon(Icons.verified_outlined),
                                    label: const Text(
                                        'تحقق من CI وسجل التراجع عند الفشل'),
                                  ),
                              ],
                            );
                          }),
                        ],
                      ],
                    ),
                  ),
                )),
          ],
        ],
      );

  Future<Map<String, dynamic>> _guardianPostJson(
      String path, Map<String, dynamic> body,
      {Set<int> acceptedStatuses = const <int>{200}}) async {
    Future<http.Response> send() => _httpClient
        .post(Uri.parse(_base + path),
            headers: _headers, body: jsonEncode(body))
        .timeout(const Duration(seconds: 45));
    var response = await send();
    if (response.statusCode == 401 && await _refreshSession()) {
      response = await send();
    }
    if (!acceptedStatuses.contains(response.statusCode)) {
      throw Exception(
          'تعذر تنفيذ طلب الحارس (' + response.statusCode.toString() + ')');
    }
    return Map<String, dynamic>.from(jsonDecode(response.body) as Map);
  }

  Future<void> _proposeAndReviewGuardianRepair(
      Map<String, dynamic> diagnosis) async {
    final diagnosisId = (diagnosis['id'] ?? '').toString();
    if (diagnosisId.isEmpty || _guardianRepairBusy.contains(diagnosisId)) {
      return;
    }
    setState(() => _guardianRepairBusy.add(diagnosisId));
    try {
      final generated = await _guardianPostJson(
        '/v1/brain/guardian/repairs/propose',
        {'diagnosisId': diagnosisId},
      );
      if (generated['ok'] != true ||
          generated['proposal'] is! Map ||
          (generated['proposalHash'] ?? '').toString().length != 64) {
        throw Exception('لم ينتج الحارس مقترح إصلاح صالحًا للمراجعة');
      }
      final proposal = Map<String, dynamic>.from(generated['proposal'] as Map);
      final files = (proposal['files'] as List? ?? [])
          .whereType<Map>()
          .map((file) => Map<String, dynamic>.from(file))
          .toList(growable: false);
      if (files.isEmpty)
        throw Exception('المقترح لا يحتوي ملفات قابلة للمراجعة');
      final hash = generated['proposalHash'].toString();
      final approved = await showDialog<bool>(
        context: context,
        barrierDismissible: false,
        builder: (dialogContext) => AlertDialog(
          title: const Text('مراجعة إصلاح BARQ Guardian'),
          content: SizedBox(
            width: double.maxFinite,
            child: SingleChildScrollView(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                mainAxisSize: MainAxisSize.min,
                children: [
                  Text(
                      'المشروع: ${proposal['projectKey'] ?? diagnosis['project_key'] ?? '—'}'),
                  const SizedBox(height: 6),
                  const Text('نسخة المصدر التي بُني عليها الإصلاح:'),
                  SelectableText(
                    (proposal['sourceCommit'] ?? '—').toString(),
                    style: const TextStyle(fontSize: 11, color: _gold),
                  ),
                  const SizedBox(height: 8),
                  Text('الفرع المقترح: ${proposal['slug'] ?? '—'}'),
                  const SizedBox(height: 8),
                  const Text('بصمة SHA-256 للمقترح المعروض:'),
                  SelectableText(hash,
                      style: const TextStyle(fontSize: 11, color: _gold)),
                  const SizedBox(height: 12),
                  ...files.map((file) => Padding(
                        padding: const EdgeInsets.only(bottom: 12),
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Text((file['path'] ?? '').toString(),
                                style: const TextStyle(
                                    fontWeight: FontWeight.bold)),
                            const SizedBox(height: 5),
                            SelectableText(
                              (file['content'] ?? '').toString(),
                              textDirection: TextDirection.ltr,
                              style: const TextStyle(
                                  fontFamily: 'monospace', fontSize: 10),
                            ),
                          ],
                        ),
                      )),
                  const Text(
                    'لن ينفذ أي شيء قبل موافقتك. الموافقة تنشئ فرعًا وCommit وطلب مراجعة Draft فقط؛ لا دمج ولا نشر.',
                    style: TextStyle(color: Colors.white70, fontSize: 12),
                  ),
                ],
              ),
            ),
          ),
          actions: [
            TextButton(
                onPressed: () => Navigator.pop(dialogContext, false),
                child: const Text('رفض المقترح')),
            FilledButton(
                onPressed: () => Navigator.pop(dialogContext, true),
                child: const Text('أوافق على هذا الإصلاح')),
          ],
        ),
      );
      if (approved != true || !mounted) return;
      final execution = await _guardianPostJson(
        '/v1/brain/guardian/repairs/execute',
        {
          'diagnosisId': diagnosisId,
          'approved': true,
          'proposalHash': hash,
          'proposal': proposal,
        },
        acceptedStatuses: const <int>{201},
      );
      if (!mounted) return;
      setState(() {
        _guardianRepairStates[diagnosisId] = {
          'slug': proposal['slug'],
          'proposalHash': hash,
          'execution': execution,
        };
      });
      await _loadBrainDiagnoses();
      final pullRequest = execution['pullRequest'];
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
            content: Text(pullRequest is Map
                ? 'أُنشئ طلب مراجعة Draft رقم ${pullRequest['number']}؛ ينتظر فحوص CI'
                : 'أُنشئ الفرع والCommit؛ طلب المراجعة ما زال قيد التجهيز')),
      );
    } catch (error) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
            content: Text(error.toString().replaceFirst('Exception: ', ''))),
      );
    } finally {
      if (mounted) setState(() => _guardianRepairBusy.remove(diagnosisId));
    }
  }

  Future<void> _verifyGuardianRepair(Map<String, dynamic> diagnosis) async {
    final diagnosisId = (diagnosis['id'] ?? '').toString();
    final state = _guardianRepairStates[diagnosisId];
    if (diagnosisId.isEmpty || _guardianRepairBusy.contains(diagnosisId))
      return;
    setState(() => _guardianRepairBusy.add(diagnosisId));
    try {
      final verification = await _guardianPostJson(
        '/v1/brain/guardian/repairs/verify',
        {'diagnosisId': diagnosisId},
        acceptedStatuses: const <int>{200, 409},
      );
      if (!mounted) return;
      setState(() {
        _guardianRepairStates[diagnosisId] = {
          ...?state,
          'verification': verification,
        };
      });
      await _loadBrainDiagnoses();
      final rollback = verification['rollback'];
      final message = verification['ok'] == true
          ? 'نجحت فحوص CI على Commit الإصلاح نفسه؛ لا دمج ولا نشر.'
          : rollback is Map && rollback['ok'] == true
              ? 'فشل CI؛ أُغلق طلب المراجعة Draft واحتُفظ بالفرع للتدقيق.'
              : 'لم يكتمل التحقق بعد: ${verification['reasonCode'] ?? 'غير معروف'}';
      ScaffoldMessenger.of(context)
          .showSnackBar(SnackBar(content: Text(message)));
    } catch (error) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
            content: Text(error.toString().replaceFirst('Exception: ', ''))),
      );
    } finally {
      if (mounted) setState(() => _guardianRepairBusy.remove(diagnosisId));
    }
  }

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
