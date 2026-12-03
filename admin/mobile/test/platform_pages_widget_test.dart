import 'package:material_ui/material_ui.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:barq_admin/main.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  const secureStorage = MethodChannel(
    'plugins.it_nomads.com/flutter_secure_storage',
  );

  setUp(() async {
    SharedPreferences.setMockInitialValues({});
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(secureStorage, (call) async => null);
  });

  tearDown(() {
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(secureStorage, null);
  });

  testWidgets('owner sign-in shows only the master code flow', (
    tester,
  ) async {
    await tester.pumpWidget(const BarqAdminApp());
    await tester.pumpAndSettle();

    expect(find.text('دخول مالك BARQ Admin'), findsOneWidget);
    expect(find.text('رمز المالك الرئيسي'), findsOneWidget);
    expect(find.textContaining('Google'), findsNothing);
    expect(find.textContaining('رمز التفعيل'), findsNothing);
  });

  Future<void> openAdminTab(WidgetTester tester, String label) async {
    await tester.pumpWidget(const BarqAdminApp());
    await tester.pumpAndSettle();
    await tester.tap(find.text(label).last);
    await tester.pumpAndSettle();
  }

  testWidgets('Platform overview is reachable and owner-gated', (
    tester,
  ) async {
    await openAdminTab(tester, 'إدارة المنصة');

    expect(find.text('إدارة المنصة'), findsWidgets);
    expect(
      find.textContaining('ملخص تشغيلي للقراءة فقط'),
      findsOneWidget,
    );
    final privacyNote = tester.widget(
      find.textContaining('ملخص تشغيلي للقراءة فقط'),
    );
    expect(
      privacyNote.toString(),
      contains('لا يعرض محتوى الرسائل أو بيانات الحسابات الخاصة'),
    );
    expect(
      find.text('سجّل الدخول بحساب المالك لعرض ملخص المنصة'),
      findsOneWidget,
    );
    expect(find.text('إجمالي المستخدمين'), findsNothing);
    expect(find.text('إجمالي المجموعات'), findsNothing);
    expect(find.text('سلامة الخدمات'), findsNothing);
    expect(find.text('قاعدة بيانات BARQ Admin'), findsNothing);
    expect(find.text('جرد الإعدادات والربط'), findsNothing);
    expect(find.text('إعداد BARQ Brain'), findsNothing);
    expect(find.text('تشخيص الخدمات'), findsNothing);
    expect(find.text('فحص الخدمات الآن'), findsNothing);
    expect(find.text('سجل الحوادث التشغيلية'), findsOneWidget);
    expect(find.text('تحديث سجل الحوادث'), findsNothing);
    await tester.scrollUntilVisible(
      find.text('سجّل الدخول بحساب المالك لعرض سجل الحوادث'),
      300,
      scrollable: find.byType(Scrollable).last,
    );
    expect(
      find.text('سجّل الدخول بحساب المالك لعرض سجل الحوادث'),
      findsOneWidget,
    );
    expect(find.text('سر التوقيع'), findsNothing);
  });

  testWidgets('Launch readiness screen shows evidence-based release gates', (
    tester,
  ) async {
    await tester.pumpWidget(const BarqAdminApp());
    await tester.pumpAndSettle();
    await tester.tap(find.byTooltip('مساحة النمو والإطلاق'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('جاهزية الإطلاق').last);
    await tester.pumpAndSettle();

    expect(
        find.text(
            'قائمة متابعة داخل BARQ Admin. الحالات تعكس الأدلة المسجلة فقط؛ لا تعني أن التطبيق جاهز للنشر.'),
        findsOneWidget);
    expect(find.text('اكتمال الكود واختبارات CI'), findsOneWidget);
    await tester.scrollUntilVisible(
      find.text('اختبار Preview المعزول'),
      250,
    );
    expect(find.text('اختبار Preview المعزول'), findsOneWidget);
    await tester.scrollUntilVisible(
      find.text('اختبار الهاتف الحقيقي'),
      250,
    );
    expect(find.text('اختبار الهاتف الحقيقي'), findsOneWidget);
    await tester.scrollUntilVisible(
      find.text('يتطلب موافقة المالك'),
      250,
    );
    expect(find.text('يتطلب موافقة المالك'), findsOneWidget);
    expect(find.text('جاهز للإطلاق'), findsNothing);
    await tester.scrollUntilVisible(
      find.textContaining('لا يتم إنشاء APK أو دمج PR أو النشر'),
      250,
    );
    expect(find.textContaining('لا يتم إنشاء APK أو دمج PR أو النشر'),
        findsOneWidget);
  });

  testWidgets('Campaign drafts are owner-gated and never show publish controls',
      (
    tester,
  ) async {
    await tester.pumpWidget(const BarqAdminApp());
    await tester.pumpAndSettle();
    await tester.tap(find.byTooltip('مساحة النمو والإطلاق'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('مسودات التسويق').last);
    await tester.pumpAndSettle();

    expect(find.text('مسودات التسويق'), findsWidgets);
    expect(find.text('سجّل الدخول بحساب المالك لعرض مسودات التسويق'),
        findsOneWidget);
    expect(find.text('نشر الآن'), findsNothing);
    expect(find.text('إرسال الحملة'), findsNothing);
    expect(find.text('إنشاء مسودة'), findsNothing);
  });

  testWidgets('Growth metrics screen explains unavailable trusted sources', (
    tester,
  ) async {
    await tester.pumpWidget(const BarqAdminApp());
    await tester.pumpAndSettle();
    await tester.tap(find.byTooltip('مساحة النمو والإطلاق'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('مؤشرات النمو').last);
    await tester.pumpAndSettle();

    expect(find.text('مؤشرات النمو'), findsWidgets);
    expect(
      find.text('سجّل الدخول بحساب المالك لعرض مؤشرات النمو'),
      findsOneWidget,
    );
    expect(find.textContaining('لا تُعرض أرقام تقديرية'), findsOneWidget);
    expect(find.text('تسجيل ملاحظة'), findsNothing);
    expect(find.text('إنشاء تجربة نمو'), findsNothing);
  });

  testWidgets('Users page is reachable and protects account data', (
    tester,
  ) async {
    await openAdminTab(tester, 'المستخدمون');

    expect(find.text('المستخدمون'), findsWidgets);
    expect(
      find.textContaining('أرقام الهاتف مخفية في القائمة'),
      findsOneWidget,
    );
    expect(find.text('ابحث بالاسم أو اسم برق أو رقم الهاتف'), findsOneWidget);
    expect(
      find.text('سجّل الدخول بحساب المالك لعرض المستخدمين'),
      findsOneWidget,
    );
    expect(find.textContaining('كلمة المرور'), findsNothing);
    expect(find.textContaining('الرسائل الخاصة'), findsNothing);
  });

  testWidgets('Groups page is reachable and does not expose private content', (
    tester,
  ) async {
    await openAdminTab(tester, 'المجموعات');

    expect(find.text('المجموعات'), findsWidgets);
    expect(
      find.textContaining('لا يتم فتح الرسائل أو الوسائط الخاصة'),
      findsOneWidget,
    );
    expect(find.text('ابحث باسم المجموعة أو وصفها'), findsOneWidget);
    expect(
      find.text('سجّل الدخول بحساب المالك لعرض المجموعات'),
      findsOneWidget,
    );
    expect(find.text('لا توجد مجموعات'), findsNothing);
    expect(find.text('مجموعة برق'), findsNothing);
    expect(find.textContaining('محتوى الرسائل'), findsNothing);
  });
  testWidgets('BARQ Brain diagnosis screen is owner-gated and privacy-aware', (
    tester,
  ) async {
    await tester.pumpWidget(const BarqAdminApp());
    await tester.pumpAndSettle();
    for (var attempt = 0;
        attempt < 10 && find.byType(ListView).evaluate().isEmpty;
        attempt++) {
      await tester.pump(const Duration(milliseconds: 100));
    }
    expect(find.byType(ListView), findsWidgets);
    for (var attempt = 0;
        attempt < 6 &&
            find.text('تشخيص BARQ Brain').hitTestable().evaluate().isEmpty;
        attempt++) {
      await tester.drag(find.byType(ListView).first, const Offset(0, -420));
      await tester.pumpAndSettle();
    }
    await tester.tap(find.text('تشخيص BARQ Brain').hitTestable().first);
    await tester.pumpAndSettle();

    expect(find.text('تشخيص BARQ Brain'), findsWidgets);
    expect(find.text('يلزم تسجيل الدخول'), findsOneWidget);
    expect(
      find.text('أدخل رمز المالك لعرض التشخيصات'),
      findsOneWidget,
    );
    expect(
      find.textContaining('لا يقرأ الرسائل أو الوسائط أو أرقام الهواتف'),
      findsOneWidget,
    );
    expect(find.text('حلّل بالأدلة'), findsNothing);
  });

  testWidgets(
      'Background scheduling screen explains opt-in and offline behavior', (
    tester,
  ) async {
    await tester.pumpWidget(const BarqAdminApp());
    await tester.pumpAndSettle();
    for (var attempt = 0;
        attempt < 10 && find.byType(ListView).evaluate().isEmpty;
        attempt++) {
      await tester.pump(const Duration(milliseconds: 100));
    }
    expect(find.byType(ListView), findsWidgets);
    for (var attempt = 0;
        attempt < 6 &&
            find
                .text('جدولة المراقبة والمزامنة')
                .hitTestable()
                .evaluate()
                .isEmpty;
        attempt++) {
      await tester.drag(find.byType(ListView).first, const Offset(0, -420));
      await tester.pumpAndSettle();
    }
    await tester.tap(find.text('جدولة المراقبة والمزامنة').hitTestable().first);
    await tester.pumpAndSettle();

    expect(find.text('جدولة المراقبة والمزامنة'), findsWidgets);
    expect(find.text('تشغيل الفحوص الدورية'), findsOneWidget);
    expect(find.textContaining('الهاتف غير المتصل يعرض آخر نسخة محفوظة'),
        findsOneWidget);
    expect(
        find.text('سجّل الدخول بحساب المالك لإعداد الجدولة'), findsOneWidget);
  });

  testWidgets('switching between every Admin page keeps the widget tree stable',
      (tester) async {
    await tester.pumpWidget(const BarqAdminApp());
    await tester.pumpAndSettle();

    Future<void> tapBottomTab(String label) async {
      await tester.tap(find.text(label).last);
      await tester.pumpAndSettle();
    }

    // Exercise the new conversation list and repeated in-place page changes.
    await tapBottomTab('المحادثات');
    expect(find.text('محادثات BARQ Brain'), findsOneWidget);
    for (final label in [
      'المحادثات',
      'الموافقات',
      'السجل',
      'المستخدمون',
      'المجموعات',
      'إدارة المنصة',
      'الرئيسية',
      'المستخدمون',
      'الرئيسية',
    ]) {
      await tapBottomTab(label);
    }

    Future<void> openGrowthPage(String label) async {
      await tester.tap(find.byTooltip('مساحة النمو والإطلاق'));
      await tester.pumpAndSettle();
      await tester.tap(find.text(label).last);
      await tester.pumpAndSettle();
    }

    await openGrowthPage('جاهزية الإطلاق');
    await tapBottomTab('المحادثات');
    await openGrowthPage('مسودات التسويق');
    await tapBottomTab('الرئيسية');
    await openGrowthPage('مؤشرات النمو');
    await tapBottomTab('إدارة المنصة');
    await tapBottomTab('المجموعات');
    await tapBottomTab('الرئيسية');

    expect(tester.takeException(), isNull);
  });
}
