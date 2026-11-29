import 'package:flutter/painting.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:barq/main.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  test('BARQ configures a bounded decoded-image cache for older devices', () {
    configureBarqImageCache();

    final cache = PaintingBinding.instance.imageCache;
    expect(cache.maximumSize, barqImageCacheMaxEntries);
    expect(cache.maximumSizeBytes, barqImageCacheMaxBytes);
    expect(barqImageCacheMaxEntries, 80);
    expect(barqImageCacheMaxBytes, 32 * 1024 * 1024);
  });
}
