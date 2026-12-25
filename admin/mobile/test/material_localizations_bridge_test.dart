import 'package:material_ui/material_ui.dart';
import 'package:flutter/material.dart' as legacy;
import 'package:flutter_test/flutter_test.dart';

void main() {
  testWidgets(
    'legacy selectable text opens its copy toolbar inside MaterialUi bridge',
    (tester) async {
      await tester.pumpWidget(
        MaterialApp(
          localizationsDelegates: GlobalMaterialLocalizations.delegates,
          supportedLocales: const [Locale('en')],
          builder: (context, child) => MaterialUiCompatibilityBridge(
            child: child ?? const SizedBox.shrink(),
          ),
          home: const legacy.Scaffold(
            body: Center(
              child: legacy.SelectableText('BARQ copy regression check'),
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();

      await tester.longPress(find.byType(legacy.SelectableText));
      await tester.pumpAndSettle();

      expect(tester.takeException(), isNull);
      expect(find.text('Copy'), findsOneWidget);
    },
  );
}
