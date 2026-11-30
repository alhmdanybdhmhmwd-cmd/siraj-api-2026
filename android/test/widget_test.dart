import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';
import 'package:file_picker/file_picker.dart';
import 'package:material_ui/material_ui.dart';
import 'package:nearby_connections/nearby_connections.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:firebase_messaging/firebase_messaging.dart';
import 'package:barq/main.dart';
import 'package:barq/barq_identity.dart';

void main() {
  test('downloaded media is routed to gallery or private downloads by file type', () {
    expect(barqDownloadedMediaKind('photo.jpg'), BarqDownloadedMediaKind.image);
    expect(barqDownloadedMediaKind('clip.MP4'), BarqDownloadedMediaKind.video);
    expect(barqDownloadedMediaKind('voice.m4a'), BarqDownloadedMediaKind.file);
    expect(barqDownloadedMediaKind('document.pdf'), BarqDownloadedMediaKind.file);
  });

  test('downloaded file names cannot escape the BARQ destination folder', () {
    expect(barqSafeDownloadedFileName('../../photo.jpg'), 'photo.jpg');
    expect(barqSafeDownloadedFileName(r'C:\private\clip.mp4'), 'clip.mp4');
    expect(barqSafeDownloadedFileName(''), 'barq_download');
  });
  test('downloaded file names preserve Arabic letters and replace control characters', () {
    expect(barqSafeDownloadedFileName('تقرير برق 2026.pdf'), 'تقرير برق 2026.pdf');
    expect(barqSafeDownloadedFileName('report\nfinal.pdf'), 'report_final.pdf');
  });

  test('fixed-size thumbnails decode at three times their logical width', () {
    expect(barqThumbnailCacheWidth(44), 132);
    expect(barqThumbnailCacheWidth(52), 156);
    expect(barqThumbnailCacheWidth(72), 216);
    expect(barqThumbnailCacheWidth(0), 1);
  });

  test('error messages remove framework prefixes without hiding HTTP status codes', () {
    expect(cleanError(Exception('تعذر تنزيل الحزمة (404).')), 'تعذر تنزيل الحزمة (404).');
    expect(cleanError(StateError('تعذر تنزيل الحزمة (404).')), 'تعذر تنزيل الحزمة (404).');
    expect(cleanError(Exception('')), 'حدث خطأ غير متوقع. حاول مرة أخرى.');
    expect(cleanError(StateError('')), 'حدث خطأ غير متوقع. حاول مرة أخرى.');
  });

  test('approved BARQ conversation filters keep the compact navigation labels', () {
    expect(barqConversationFilterLabels, ['الكل', 'المجموعات', 'المكالمات', 'الأشخاص']);
  });

  test('cached authenticated session can open immediately without network validation', () {
    expect(barqCanOpenCachedSession(hasToken: true, hasCachedUser: true), isTrue);
    expect(barqCanOpenCachedSession(hasToken: true, hasCachedUser: false), isFalse);
    expect(barqCanOpenCachedSession(hasToken: false, hasCachedUser: true), isFalse);
  });

  test('conversation rows use server previews and never invent unread counts or times', () {
    final presentation = barqConversationPresentation({
      'last_message': {'body': 'مرحباً بك', 'created_at': '2026-11-28T10:30:00Z'},
      'last_message_at': '2026-11-28T10:30:00Z',
      'unread_count': 3,
    });
    expect(presentation['preview'], 'مرحباً بك');
    expect(presentation['timestamp'], '2026-11-28T10:30:00Z');
    expect(presentation['unreadCount'], 3);

    final contactOnly = barqConversationPresentation({'username': 'barq_friend'});
    expect(contactOnly['preview'], 'ابدأ المحادثة');
    expect(contactOnly['timestamp'], '');
    expect(contactOnly['unreadCount'], 0);
  });

  test('cached conversation rows sort by latest activity and keep stable order without timestamps', () {
    final rows = barqSortConversationRows([
      {'id': 'older', 'lastMessageAt': '2026-11-20T10:00:00Z'},
      {'id': 'newer', 'lastMessageAt': '2026-11-28T10:00:00Z'},
      {'id': 'contact'},
    ]);
    expect(rows.map((row) => row['id']).toList(), ['newer', 'older', 'contact']);
  });

  test('cached conversation ordering tolerates malformed timestamps', () {
    final rows = barqSortConversationRows([
      {'id': 'invalid', 'lastMessageAt': 'not-a-date'},
      {'id': 'valid', 'lastMessageAt': '2026-11-28T10:00:00Z'},
    ]);
    expect(rows.map((row) => row['id']).toList(), ['valid', 'invalid']);
    expect(barqConversationActivityTime({'lastMessageAt': 'not-a-date'}), 0);
  });

  test('conversation preview handles attachment-only messages and clamps invalid unread values', () {
    final presentation = barqConversationPresentation({
      'lastMessage': {'attachment_id': 'media-1'},
      'unread_count': -4,
    });
    expect(presentation['preview'], '📎 مرفق');
    expect(presentation['unreadCount'], 0);
  });

  test('BARQ friend invitation shares the public app download link', () {
    expect(barqInviteMessage, contains('برق — BARQ'));
    expect(barqInviteMessage, contains(barqPlayStoreUrl));
    expect(barqPlayStoreUrl,
        'https://play.google.com/store/apps/details?id=com.barq.app');
    expect(barqInviteMessage, isNot(contains('رمز دعوة')));
  });

  testWidgets('private memory load failure is distinct from an empty memory list and can retry', (tester) async {
    var retried = false;
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: PrivateMemoryLoadError(onRetry: () => retried = true),
        ),
      ),
    );

    expect(find.text('تعذر تحميل ذكرياتك'), findsOneWidget);
    expect(find.text('تحقق من اتصالك وحاول التحديث. لم نحذف ذكرياتك المحفوظة.'), findsOneWidget);
    await tester.tap(find.text('إعادة المحاولة'));
    await tester.pump();
    expect(retried, isTrue);
  });

  test('private memory photo uploads continue after one photo fails', () async {
    final attempted = <String>[];
    final failed = await uploadPrivateMemoryPhotosSequentially(
      memoryId: 'memory-1',
      photos: [
        {'name': 'first.jpg', 'bytes': <int>[1, 2], 'contentType': 'image/jpeg'},
        {'name': 'second.png', 'bytes': <int>[3, 4], 'contentType': 'image/png'},
      ],
      upload: ({
        required String memoryId,
        required List<int> bytes,
        required String fileName,
        required String contentType,
      }) async {
        expect(memoryId, 'memory-1');
        attempted.add(fileName);
        if (fileName == 'first.jpg') throw Exception('simulated upload failure');
      },
    );

    expect(attempted, ['first.jpg', 'second.png']);
    expect(failed, ['first.jpg']);
  });

  testWidgets('private and group chat wallpaper uses a premium gradient', (tester) async {
    await tester.pumpWidget(MaterialApp(
      home: Builder(builder: (context) {
        final decoration = barqChatWallpaperDecoration(
          context,
          const Color(0xFF071A2D),
        );
        expect(decoration.gradient, isA<LinearGradient>());
        expect((decoration.gradient! as LinearGradient).colors, hasLength(3));
        return const SizedBox();
      }),
    ));
  });

  test('SPARK replies are formatted for the authors private chat', () {
    expect(
      barqSparkPrivateReplyMessage(caption: '  مساء الخير  ', reply: '  أهلاً  '),
      '↩️ رد على SPARK\nمساء الخير\n\nأهلاً',
    );
    expect(
      barqSparkPrivateReplyMessage(caption: '', reply: 'رد مختصر'),
      '↩️ رد على SPARK\nلحظة من SPARK\n\nرد مختصر',
    );
  });
  test('SPARK private replies are recognized for their dedicated chat card', () {
    final parsed = parseBarqSparkPrivateReply(
      barqSparkPrivateReplyMessage(caption: 'لحظة جميلة', reply: 'أعجبتني'),
    );
    expect(parsed, {'caption': 'لحظة جميلة', 'reply': 'أعجبتني'});
    expect(parseBarqSparkPrivateReply('رسالة عادية'), isNull);
  });

  test('notification deep links wait until initial app data is ready', () {
    expect(barqCanHandlePendingNotification(
      initialRefreshComplete: false,
      alreadyHandling: false,
      hasSession: true,
    ), isFalse);
    expect(barqCanHandlePendingNotification(
      initialRefreshComplete: true,
      alreadyHandling: true,
      hasSession: true,
    ), isFalse);
    expect(barqCanHandlePendingNotification(
      initialRefreshComplete: true,
      alreadyHandling: false,
      hasSession: false,
    ), isFalse);
    expect(barqCanHandlePendingNotification(
      initialRefreshComplete: true,
      alreadyHandling: false,
      hasSession: true,
    ), isTrue);
  });

  test('Android back returns to chats then clears chat search before exit', () {
    expect(barqHomeCanPop(selectedTab: 1, conversationQuery: ''), isFalse);
    expect(barqHomeCanPop(selectedTab: 2, conversationQuery: ''), isFalse);
    expect(barqHomeCanPop(selectedTab: 3, conversationQuery: ''), isFalse);
    expect(barqHomeCanPop(selectedTab: 0, conversationQuery: '  '), isTrue);
    expect(barqHomeCanPop(selectedTab: 0, conversationQuery: 'barq'), isFalse);
  });

  test('background work pauses only when the app is hidden or detached', () {
    expect(barqShouldPauseBackgroundWork(AppLifecycleState.resumed), isFalse);
    expect(barqShouldPauseBackgroundWork(AppLifecycleState.inactive), isFalse);
    expect(barqShouldPauseBackgroundWork(AppLifecycleState.hidden), isTrue);
    expect(barqShouldPauseBackgroundWork(AppLifecycleState.paused), isTrue);
    expect(barqShouldPauseBackgroundWork(AppLifecycleState.detached), isTrue);
  });

  test('optional realtime connects only with a session, endpoint and resumed app', () {
    expect(barqRealtimeCanConnect(authToken: 'session', appResumed: true, socketUrl: 'wss://example.test'), isTrue);
    expect(barqRealtimeCanConnect(authToken: null, appResumed: true, socketUrl: 'wss://example.test'), isFalse);
    expect(barqRealtimeCanConnect(authToken: '', appResumed: true, socketUrl: 'wss://example.test'), isFalse);
    expect(barqRealtimeCanConnect(authToken: 'session', appResumed: false, socketUrl: 'wss://example.test'), isFalse);
    expect(barqRealtimeCanConnect(authToken: 'session', appResumed: true, socketUrl: ''), isFalse);
  });

  test('realtime events refresh only the matching direct conversation', () {
    expect(
      barqRealtimeMessageMatchesConversation(
        {'type': 'message', 'senderId': 'friend-1', 'receiverId': 'me'},
        'friend-1',
      ),
      isTrue,
    );
    expect(
      barqRealtimeMessageMatchesConversation(
        {'type': 'message', 'senderId': 'me', 'receiverId': 'friend-1'},
        'friend-1',
      ),
      isTrue,
    );
    expect(
      barqRealtimeMessageMatchesConversation(
        {'type': 'message', 'senderId': 'other', 'receiverId': 'me'},
        'friend-1',
      ),
      isFalse,
    );
    expect(
      barqRealtimeMessageMatchesConversation(
        {'type': 'presence', 'senderId': 'friend-1'},
        'friend-1',
      ),
      isFalse,
    );
    expect(
      barqRealtimeMessageMatchesConversation(
        {'type': 'message', 'senderId': 'friend-1'},
        '',
      ),
      isFalse,
    );
  });

  test('notification tap routing validates private chat, group and SPARK destinations', () {
    expect(
      barqNotificationRouteFromData({'type': 'direct_message', 'senderId': 'user-7'}),
      {'type': 'direct_message', 'senderId': 'user-7'},
    );
    expect(
      barqNotificationRouteFromData({'type': 'group_message', 'groupId': 'group-4'}),
      {'type': 'group_message', 'groupId': 'group-4'},
    );
    expect(
      barqNotificationRouteFromData({'type': 'status_update'}),
      {'type': 'status_update'},
    );
    expect(
      barqNotificationRouteFromData({'type': 'status_update', 'statusId': 'spark-9'}),
      {'type': 'status_update', 'statusId': 'spark-9'},
    );
    expect(barqNotificationRouteFromData({'type': 'direct_message'}), isNull);
    expect(barqNotificationRouteFromData({'type': 'group_message', 'groupId': ' '}), isNull);
    expect(barqNotificationRouteFromData({'type': 'unknown', 'senderId': 'user-7'}), isNull);
  });

  test('Nearby requests only permissions supported by the Android API level', () {
    expect(barqNearbyPermissionNamesForAndroidSdk(26), ['location', 'bluetooth']);
    expect(barqNearbyPermissionNamesForAndroidSdk(30), ['location', 'bluetooth']);
    expect(barqNearbyPermissionNamesForAndroidSdk(31), ['location', 'bluetoothAdvertise', 'bluetoothConnect', 'bluetoothScan']);
    expect(barqNearbyPermissionNamesForAndroidSdk(32), ['location', 'bluetoothAdvertise', 'bluetoothConnect', 'bluetoothScan']);
    expect(barqNearbyPermissionNamesForAndroidSdk(33), ['bluetoothAdvertise', 'bluetoothConnect', 'bluetoothScan', 'nearbyWifiDevices']);
    expect(barqNearbyPermissionNamesForAndroidSdk(37), ['bluetoothAdvertise', 'bluetoothConnect', 'bluetoothScan', 'nearbyWifiDevices']);
  });

  test('Nearby payload transfer treats failure and cancellation as failed', () {
    expect(barqNearbyPayloadTransferFailed(PayloadStatus.FAILURE), isTrue);
    expect(barqNearbyPayloadTransferFailed(PayloadStatus.CANCELED), isTrue);
    expect(barqNearbyPayloadTransferFailed(PayloadStatus.SUCCESS), isFalse);
    expect(barqNearbyPayloadTransferFailed(PayloadStatus.IN_PROGRESS), isFalse);
    expect(barqNearbyPayloadTransferFailed(PayloadStatus.NONE), isFalse);
  });

  test('Nearby outgoing text validates sender, contact, stable ID and body', () {
    const id = 'a1b2c3d4e5f60708a1b2c3d4e5f60708';
    const contacts = {'friend-1'};
    expect(isValidBarqNearbyOutgoingText(
      senderId: 'me', currentUserId: 'me', receiverId: 'friend-1',
      knownContacts: contacts, messageId: id, body: 'hello',
    ), isTrue);
    expect(isValidBarqNearbyOutgoingText(
      senderId: 'spoofed', currentUserId: 'me', receiverId: 'friend-1',
      knownContacts: contacts, messageId: id, body: 'hello',
    ), isFalse);
    expect(isValidBarqNearbyOutgoingText(
      senderId: 'me', currentUserId: 'me', receiverId: 'stranger',
      knownContacts: contacts, messageId: id, body: 'hello',
    ), isFalse);
    expect(isValidBarqNearbyOutgoingText(
      senderId: 'me', currentUserId: 'me', receiverId: 'friend-1',
      knownContacts: contacts, messageId: 'bad-id', body: 'hello',
    ), isFalse);
    expect(isValidBarqNearbyOutgoingText(
      senderId: 'me', currentUserId: 'me', receiverId: 'friend-1',
      knownContacts: contacts, messageId: id, body: '   ',
    ), isFalse);
    expect(isValidBarqNearbyOutgoingText(
      senderId: 'me', currentUserId: 'me', receiverId: 'friend-1',
      knownContacts: contacts, messageId: id, body: List.filled(5001, 'x').join(),
    ), isFalse);
  });

  test('Nearby accepts only bounded text messages from the verified peer', () {
    final valid = <String, dynamic>{
      'kind': 'barq_text_message',
      'id': 'a1b2c3d4e5f60708a1b2c3d4e5f60708',
      'senderId': 'friend-1',
      'receiverId': 'me',
      'body': 'رسالة قريبة',
    };
    expect(isValidBarqNearbyTextPayload(valid, peerId: 'friend-1', currentUserId: 'me'), isTrue);
    expect(isValidBarqNearbyTextPayload({...valid, 'senderId': 'stranger'}, peerId: 'friend-1', currentUserId: 'me'), isFalse);
    expect(isValidBarqNearbyTextPayload({...valid, 'receiverId': 'other'}, peerId: 'friend-1', currentUserId: 'me'), isFalse);
    expect(isValidBarqNearbyTextPayload({...valid, 'id': 'x'.padRight(129, 'x')}, peerId: 'friend-1', currentUserId: 'me'), isFalse);
    expect(isValidBarqNearbyTextPayload({...valid, 'id': 'bad id'}, peerId: 'friend-1', currentUserId: 'me'), isFalse);
    expect(isValidBarqNearbyTextPayload({...valid, 'id': 'a1b2c3d4e5f60708'}, peerId: 'friend-1', currentUserId: 'me'), isFalse);
    expect(isValidBarqNearbyTextPayload({...valid, 'id': 'A1B2C3D4E5F60708A1B2C3D4E5F60708'}, peerId: 'friend-1', currentUserId: 'me'), isFalse);
    expect(isValidBarqNearbyTextPayload({...valid, 'body': '   '}, peerId: 'friend-1', currentUserId: 'me'), isFalse);
    expect(isValidBarqNearbyTextPayload({...valid, 'body': List<String>.filled(5001, 'x').join()}, peerId: 'friend-1', currentUserId: 'me'), isFalse);
    expect(isValidBarqNearbyTextPayload({...valid, 'kind': 'media'}, peerId: 'friend-1', currentUserId: 'me'), isFalse);
  });

  test('international phone normalization supports Arabic digits and 00 prefix', () {
    expect(normalizeBarqInternationalPhone(' +٩٦٧ ٧٧٠٠٠٠٠٠٠ '), '+967770000000');
    expect(normalizeBarqInternationalPhone('00447911123456'), '+447911123456');
    expect(normalizeBarqRegistrationPhone('٠٧٧٠٠٠٠٠٠٠', '+967'), '+967770000000');
    expect(normalizeBarqRegistrationPhone('0770000000', '+967'), '+967770000000');
    expect(normalizeBarqRegistrationPhone('+447911123456', '+967'), '+447911123456');
    expect(normalizeBarqRegistrationPhone(' +44 7911 123456 ', '+967'), '+447911123456');
    expect(normalizeBarqRegistrationPhone(' 00 44 7911 123456 ', '+967'), '+447911123456');
    expect(normalizeBarqRegistrationPhone(' ٠٧٧٠٠٠٠٠٠٠ ', '+967'), '+967770000000');
  });

  test('registration country codes cover 206 geographic calling codes without duplicates', () {
    expect(barqCountryCodes.length, 206);
    final codes = barqCountryCodes.map((country) => country.$2).toSet();
    expect(codes.length, 206);
    for (final code in [
      '+222', '+223', '+228', '+246', '+247', '+269', '+297', '+298', '+299',
      '+350', '+378', '+383', '+389', '+423', '+501', '+590', '+594', '+596',
      '+672', '+681', '+850', '+972', '+995',
    ]) {
      expect(codes, contains(code));
    }
    // These are regional prefixes within the shared +1 plan, not country codes.
    expect(codes, isNot(contains('+1684')));
    expect(codes, isNot(contains('+1340')));
    expect(codes, isNot(contains('+1787')));
  });

  test('saved contact comparison normalizes Arabic digits and phone punctuation', () {
    expect(
      normalizeBarqContactPhoneDigits('+٩٦٧ (٧٧) ٠٠٠-٠٠٠١'),
      '967770000001',
    );
    expect(
      normalizeBarqContactPhoneDigits('+967 77 000 0001'),
      normalizeBarqContactPhoneDigits('+٩٦٧ (٧٧) ٠٠٠-٠٠٠١'),
    );
    expect(normalizeBarqContactPhoneDigits('---'), isEmpty);
  });

  test('conversation search matches message text and sender case-insensitively', () {
    final messages = [
      {'id': '1', 'body': 'مرحبا يا صديقي', 'display_name': 'Ali'},
      {'id': '2', 'body': 'Good morning', 'display_name': 'Sara'},
      {'id': '3', 'body': 'رسالة أخرى', 'display_name': 'Ali'},
    ];

    expect(searchConversationMessages(messages, 'صديقي').map((m) => m['id']), ['1']);
    expect(searchConversationMessages(messages, 'ALI').map((m) => m['id']), ['1', '3']);
    expect(searchConversationMessages(messages, 'not found'), isEmpty);
    expect(searchConversationMessages(messages, '   '), isEmpty);
  });

  test('offline sync pauses only for network failures, not one rejected message', () {
    expect(barqOfflineSyncShouldPause(Exception('NETWORK_DIAGNOSTIC: SocketException')), isTrue);
    expect(barqOfflineSyncShouldPause(Exception('Reply target not found')), isFalse);
    expect(barqOfflineSyncShouldPause(Exception('Message is too long')), isFalse);
  });

  test('Nearby inbox duplicate IDs must match sender, receiver, and body', () {
    final original = <String, dynamic>{
      'id': 'a1b2c3d4e5f60708a1b2c3d4e5f60708',
      'sender_id': 'friend-1',
      'receiver_id': 'me',
      'body': 'hello',
    };
    expect(barqOfflineIncomingMessageMatches(original, Map<String, dynamic>.from(original)), isTrue);
    expect(barqOfflineIncomingMessageMatches(original, {...original, 'body': 'tampered'}), isFalse);
    expect(barqOfflineIncomingMessageMatches(original, {...original, 'sender_id': 'other'}), isFalse);
    expect(barqOfflineIncomingMessageMatches(original, {...original, 'receiver_id': 'other'}), isFalse);
  });

  test('offline reconciliation removes only an exact server copy', () {
    const id = 'a1b2c3d4e5f60708a1b2c3d4e5f60708';
    final queued = <Map<String, dynamic>>[
      {'id': id, 'sender_id': 'me', 'receiver_id': 'friend-1', 'body': 'hello'},
      {'id': 'b1b2c3d4e5f60708a1b2c3d4e5f60708', 'sender_id': 'me', 'receiver_id': 'friend-1', 'body': 'keep me'},
    ];
    final server = <Map<String, dynamic>>[
      {'id': id, 'sender_id': 'me', 'receiver_id': 'friend-1', 'body': 'hello'},
    ];
    expect(barqOfflineItemsNotOnServerPage(queued, server), [queued.last]);
  });

  test('accepted outbox removal preserves a same-ID entry with changed content or reply target', () {
    final accepted = <String, dynamic>{
      'id': 'a1b2c3d4e5f60708a1b2c3d4e5f60708',
      'sender_id': 'me',
      'receiver_id': 'friend-1',
      'body': 'hello',
      'reply_to_id': 'reply-a',
    };
    final changed = {...accepted, 'reply_to_id': 'reply-b'};
    expect(
      barqOfflineQueueWithoutExactMessage([accepted, changed], accepted),
      [changed],
    );
    expect(
      barqOfflineQueueWithoutExactMessage([accepted], accepted),
      isEmpty,
    );
  });

  test('offline reconciliation keeps a same-ID message when its content or parties differ', () {
    const id = 'a1b2c3d4e5f60708a1b2c3d4e5f60708';
    final queued = <Map<String, dynamic>>[
      {'id': id, 'sender_id': 'me', 'receiver_id': 'friend-1', 'body': 'original'},
    ];
    final server = <Map<String, dynamic>>[
      {'id': id, 'sender_id': 'me', 'receiver_id': 'friend-1', 'body': 'tampered'},
    ];
    expect(barqOfflineItemsNotOnServerPage(queued, server), queued);
    expect(barqOfflineItemsNotOnServerPage(queued, [
      {...server.single, 'sender_id': 'other', 'body': 'original'},
    ]), queued);
  });

  test('offline queue capacity rejects the first item beyond the limit', () {
    expect(barqOfflineQueueIsFull(0), isFalse);
    expect(barqOfflineQueueIsFull(199), isFalse);
    expect(barqOfflineQueueIsFull(200), isTrue);
    expect(barqOfflineQueueIsFull(201), isTrue);
    expect(barqOfflineQueueIsFull(3, limit: 3), isTrue);
  });

  test('offline queue decoding preserves empty queues and rejects corrupted data', () {
    expect(decodeBarqOfflineQueue(null), isEmpty);
    expect(decodeBarqOfflineQueue(''), isEmpty);
    expect(decodeBarqOfflineQueue('[{"id":"m1","body":"hello"}]'), [
      {'id': 'm1', 'body': 'hello'},
    ]);
    expect(() => decodeBarqOfflineQueue('{bad json'), throwsFormatException);
    expect(() => decodeBarqOfflineQueue('{"id":"m1"}'), throwsFormatException);
    expect(() => decodeBarqOfflineQueue('[{"id":"m1"}, null]'), throwsFormatException);
    expect(() => decodeBarqOfflineQueue('[{"id":"m1"}, "bad-entry"]'), throwsFormatException);
  });

  test('Nearby outbox duplicate IDs must match sender, receiver, and body', () {
    final original = <String, dynamic>{
      'id': 'a1b2c3d4e5f60708a1b2c3d4e5f60708',
      'sender_id': 'me',
      'receiver_id': 'friend-1',
      'body': 'hello',
    };
    expect(barqOfflineIncomingMessageMatches(original, Map<String, dynamic>.from(original)), isTrue);
    expect(barqOfflineIncomingMessageMatches(original, {...original, 'body': 'tampered'}), isFalse);
    expect(barqOfflineIncomingMessageMatches(original, {...original, 'sender_id': 'other'}), isFalse);
    expect(barqOfflineIncomingMessageMatches(original, {...original, 'receiver_id': 'other'}), isFalse);
  });

  test('offline queue reconciliation removes exact matches found on any server page', () {
    final queued = [
      {'id': 'offline-old', 'sender_id': 'me', 'receiver_id': 'friend-1', 'body': 'وصلت دون إنترنت'},
      {'id': 'offline-new', 'sender_id': 'me', 'receiver_id': 'friend-1', 'body': 'بانتظار المزامنة'},
    ];
    final remaining = barqOfflineItemsNotOnServerPage(queued, [
      {'id': 'offline-old', 'sender_id': 'me', 'receiver_id': 'friend-1', 'body': 'وصلت دون إنترنت'},
    ]);

    expect(remaining.map((item) => item['id']).toList(), ['offline-new']);
    expect(barqOfflineItemsNotOnServerPage(queued, []), same(queued));
  });

  test('message merge deduplicates by id and keeps chronological order', () {
    final merged = mergeMessages(
      [
        {'id': 'm2', 'created_at': '2026-11-19 10:02:00', 'body': 'second'},
        {'id': 'm1', 'created_at': '2026-11-19 10:01:00', 'body': 'first'},
      ],
      [
        {'id': 'm2', 'created_at': '2026-11-19 10:02:00', 'body': 'second updated'},
        {'id': 'm3', 'created_at': '2026-11-19 10:03:00', 'body': 'third'},
      ],
    );

    expect(merged.map((message) => message['id']).toList(), ['m1', 'm2', 'm3']);
    expect(merged[1]['body'], 'second updated');
  });

  test('field helper supports API snake_case and camelCase fields', () {
    expect(field({'display_name': 'برق'}, ['displayName', 'display_name']), 'برق');
    expect(field({}, ['username'], 'مستخدم'), 'مستخدم');
  });

  test('profile photo path is resolved for group payloads with snake_case fields', () {
    expect(
      profilePhotoPath({
        'sender_id': 'user/with space',
        'photo_updated_at': '2026-11-20 12:00:00',
      }),
      '/api/profile/photo/user%2Fwith%20space',
    );
    expect(profilePhotoPath({'id': 'without-photo'}), isEmpty);
    expect(
      profilePhotoPath({'id': 'friend-1', 'photo_url': '/api/profile/photo/friend-1'}),
      '/api/profile/photo/friend-1',
    );
  });


  test('group roles limit promotion to owners and preserve the owner account', () {
    expect(barqCanManageGroupRoles('owner', targetIsOwner: false), isTrue);
    expect(barqCanManageGroupRoles('owner', targetIsOwner: true), isFalse);
    expect(barqCanManageGroupRoles('admin', targetIsOwner: false), isFalse);
    expect(barqCanManageGroupRoles('member', targetIsOwner: false), isFalse);
  });

  test('group removal permissions prevent admins removing peers or owners', () {
    expect(
      barqCanRemoveGroupMember('owner', 'admin', targetIsOwner: false, targetIsSelf: false),
      isTrue,
    );
    expect(
      barqCanRemoveGroupMember('admin', 'member', targetIsOwner: false, targetIsSelf: false),
      isTrue,
    );
    expect(
      barqCanRemoveGroupMember('admin', 'admin', targetIsOwner: false, targetIsSelf: false),
      isFalse,
    );
    expect(
      barqCanRemoveGroupMember('member', 'member', targetIsOwner: false, targetIsSelf: false),
      isFalse,
    );
    expect(
      barqCanRemoveGroupMember('owner', 'member', targetIsOwner: true, targetIsSelf: false),
      isFalse,
    );
    expect(
      barqCanRemoveGroupMember('owner', 'member', targetIsOwner: false, targetIsSelf: true),
      isFalse,
    );
  });

  test('only an owner can transfer group ownership to another non-owner member', () {
    expect(
      barqCanTransferGroupOwnership('owner', targetIsOwner: false, targetIsSelf: false),
      isTrue,
    );
    expect(
      barqCanTransferGroupOwnership('admin', targetIsOwner: false, targetIsSelf: false),
      isFalse,
    );
    expect(
      barqCanTransferGroupOwnership('member', targetIsOwner: false, targetIsSelf: false),
      isFalse,
    );
    expect(
      barqCanTransferGroupOwnership('owner', targetIsOwner: true, targetIsSelf: false),
      isFalse,
    );
    expect(
      barqCanTransferGroupOwnership('owner', targetIsOwner: false, targetIsSelf: true),
      isFalse,
    );
  });

  test('group members can leave themselves but the owner cannot leave without transfer', () {
    expect(barqCanLeaveGroup(isSelf: true, isOwner: false), isTrue);
    expect(barqCanLeaveGroup(isSelf: true, isOwner: true), isFalse);
    expect(barqCanLeaveGroup(isSelf: false, isOwner: false), isFalse);
  });

  testWidgets('public profile page shows the selected contact details', (tester) async {
    await tester.pumpWidget(const MaterialApp(
      home: PublicProfilePage(
        person: {
          'id': 'friend-1',
          'display_name': 'صديق برق',
          'username': 'barq_friend',
          'phone': '+967700000001',
        },
        currentUserId: 'current-user',
        canMessage: true,
      ),
    ));

    expect(find.text('الملف الشخصي'), findsOneWidget);
    expect(find.text('صديق برق'), findsOneWidget);
    expect(find.text('@barq_friend'), findsNWidgets(2));
    expect(find.text('+967700000001'), findsOneWidget);
    // ListView builds off-screen children lazily; scroll to materialize the actions.
    await tester.drag(find.byType(ListView), const Offset(0, -700));
    await tester.pumpAndSettle();
    expect(find.text('حفظ الرقم في جهات الاتصال'), findsOneWidget);
    expect(find.text('إرسال رسالة'), findsOneWidget);
    final sendButton = tester.widget<FilledButton>(
      find.widgetWithText(FilledButton, 'إرسال رسالة'),
    );
    expect(sendButton.onPressed, isNotNull);
  });


  testWidgets('public profile disables messaging for the current user', (tester) async {
    await tester.pumpWidget(const MaterialApp(
      home: PublicProfilePage(
        person: {
          'id': 'current-user',
          'display_name': 'حسابي',
          'username': 'my_account',
        },
        currentUserId: 'current-user',
        canMessage: true,
      ),
    ));

    await tester.drag(find.byType(ListView), const Offset(0, -700));
    await tester.pumpAndSettle();
    final sendButton = tester.widget<FilledButton>(
      find.widgetWithText(FilledButton, 'إرسال رسالة'),
    );
    expect(sendButton.onPressed, isNull);
  });

  testWidgets('public profile accepts nested API user and hides message action by default', (tester) async {
    await tester.pumpWidget(const MaterialApp(
      home: PublicProfilePage(
        person: {
          'user': {
            'id': 'friend-2',
            'display_name': 'عضو المجموعة',
            'username': 'group_member',
          },
        },
        currentUserId: 'current-user',
      ),
    ));

    expect(find.text('عضو المجموعة'), findsOneWidget);
    expect(find.text('@group_member'), findsNWidgets(2));
    expect(find.text('إرسال رسالة'), findsNothing);
  });

  test('ephemeral messages disappear at their first-read expiry deadline', () {
    final now = DateTime.utc(2026, 11, 20, 12);
    final nowSeconds = now.millisecondsSinceEpoch ~/ 1000;
    final visible = filterExpiredEphemeralMessages([
      {'id': 'regular', 'body': 'يبقى', 'is_ephemeral': false},
      {'id': 'unread', 'body': 'بانتظار القراءة', 'is_ephemeral': true},
      {'id': 'active', 'body': 'ينتهي لاحقًا', 'is_ephemeral': true, 'delete_at': nowSeconds + 10},
      {'id': 'expired', 'body': 'انتهى', 'is_ephemeral': true, 'delete_at': nowSeconds},
      {'id': 'expired-string', 'body': 'انتهى أيضًا', 'is_ephemeral': true, 'delete_at': (nowSeconds - 1).toString()},
      {'id': 'expired-ms', 'body': 'انتهى بالمللي ثانية', 'is_ephemeral': true, 'deleteAt': (nowSeconds - 1) * 1000},
      {'id': 'expired-iso', 'body': 'انتهى بالتاريخ', 'is_ephemeral': true, 'expires_at': now.subtract(const Duration(seconds: 1)).toIso8601String()},
    ], now: now);

    expect(visible.map((message) => message['id']).toList(),
        ['regular', 'unread', 'active']);
  });
  testWidgets('own message actions allow copying and confirmed deletion', (tester) async {
    var deleted = false;
    await tester.pumpWidget(MaterialApp(
      home: Builder(builder: (context) => Scaffold(
        body: TextButton(
          onPressed: () => showMessageActions(
            context,
            message: {'id': 'message-1', 'body': 'رسالة تجريبية'},
            currentUserId: 'u1',
            canDelete: true,
            onDelete: () async { deleted = true; },
          ),
          child: const Text('فتح الإجراءات'),
        ),
      )),
    ));

    await tester.tap(find.text('فتح الإجراءات'));
    await tester.pumpAndSettle();
    expect(find.text('نسخ الرسالة'), findsOneWidget);
    expect(find.text('حذف لدى الجميع'), findsOneWidget);

    await tester.tap(find.text('حذف لدى الجميع'));
    await tester.pumpAndSettle();
    expect(find.text('حذف الرسالة؟'), findsOneWidget);
    await tester.tap(find.text('حذف لدى الجميع').last);
    await tester.pumpAndSettle();
    expect(deleted, isTrue);
  });

  testWidgets('other users message actions do not expose delete', (tester) async {
    await tester.pumpWidget(MaterialApp(
      home: Builder(builder: (context) => Scaffold(
        body: TextButton(
          onPressed: () => showMessageActions(
            context,
            message: {'id': 'message-2', 'body': 'رسالة صديق'},
            currentUserId: 'u1',
            canDelete: false,
            onDelete: () async {},
          ),
          child: const Text('فتح الإجراءات'),
        ),
      )),
    ));

    await tester.tap(find.text('فتح الإجراءات'));
    await tester.pumpAndSettle();
    expect(find.text('نسخ الرسالة'), findsOneWidget);
    expect(find.text('حذف لدى الجميع'), findsNothing);
  });

  test('quoted reply preview is bounded and handles attachment references', () {
    expect(messageReplyPreview({'reply_to_body': 'رسالة مقتبسة'}), 'رسالة مقتبسة');
    expect(messageReplyPreview({'reply_to_body': List.filled(130, 'x').join()}).length, 121);
    expect(messageReplyPreview({'reply_to_body': '{"attachmentId":"a1"}'}), 'مرفق');
    expect(messageReplyPreview({'reply_to_body': '{"attachment_id":"a2"}'}), 'مرفق');
    expect(messageReplyPreview({'reply_to_body': '{"fileName":"photo.jpg"}'}), 'مرفق');
    expect(messageReplyPreview({'reply_to_body': {'attachmentId': 'a3'}}), 'مرفق');
    expect(messageReplyPreview({'reply_to_body': ''}), 'رسالة');
  });

  testWidgets('message edit dialog returns trimmed replacement text', (tester) async {
    String? saved;
    await tester.pumpWidget(MaterialApp(
      home: Builder(builder: (context) => Scaffold(
        body: TextButton(
          onPressed: () async {
            saved = await showEditMessageDialog(context, 'النص القديم');
          },
          child: const Text('فتح التعديل'),
        ),
      )),
    ));

    await tester.tap(find.text('فتح التعديل'));
    await tester.pumpAndSettle();
    expect(find.text('تعديل الرسالة'), findsOneWidget);
    await tester.enterText(find.byType(TextField), '  النص الجديد  ');
    await tester.tap(find.text('حفظ'));
    await tester.pumpAndSettle();
    expect(saved, 'النص الجديد');
  });

  testWidgets('message action menu invokes the reply callback', (tester) async {
    Map<String, dynamic>? selected;
    await tester.pumpWidget(MaterialApp(
      home: Builder(builder: (context) => Scaffold(
        body: TextButton(
          onPressed: () => showMessageActions(
            context,
            message: {'id': 'reply-1', 'body': 'رسالة للرد'},
            currentUserId: 'u1',
            canDelete: false,
            onDelete: () async {},
            onReply: (message) async { selected = message; },
          ),
          child: const Text('فتح الإجراءات'),
        ),
      )),
    ));

    await tester.tap(find.text('فتح الإجراءات'));
    await tester.pumpAndSettle();
    expect(find.text('الرد على الرسالة'), findsOneWidget);
    await tester.tap(find.text('الرد على الرسالة'));
    await tester.pumpAndSettle();
    expect(selected?['id'], 'reply-1');
  });


  test('message reaction normalization preserves emoji and reacting user IDs', () {
    final normalized = normalizeMessageReactions([
      {'emoji': '❤️', 'user_id': 'u1'},
      {'emoji': '🔥', 'user_id': 'u2'},
    ]);
    expect(normalized, hasLength(2));
    expect(normalized.first['emoji'], '❤️');
    expect(normalized.last['user_id'], 'u2');
    expect(normalizeMessageReactions(null), isEmpty);
  });

  testWidgets('reaction chips toggle add and remove for the current user', (tester) async {
    final calls = <(String, bool)>[];
    await tester.pumpWidget(MaterialApp(
      home: Builder(builder: (context) => Scaffold(
        body: messageReactionBar(
          context: context,
          currentUserId: 'u1',
          message: {
            'reactions': [
              {'emoji': '❤️', 'user_id': 'u1'},
              {'emoji': '❤️', 'user_id': 'u2'},
              {'emoji': '🔥', 'user_id': 'u2'},
            ],
          },
          onReact: (emoji, remove) async => calls.add((emoji, remove)),
        ),
      )),
    ));

    expect(find.text('❤️ 2'), findsOneWidget);
    expect(find.text('🔥 1'), findsOneWidget);
    await tester.tap(find.widgetWithText(ActionChip, '❤️ 2'));
    await tester.pumpAndSettle();
    await tester.tap(find.widgetWithText(ActionChip, '🔥 1'));
    await tester.pumpAndSettle();
    expect(calls, [('❤️', true), ('🔥', false)]);
  });

  testWidgets('message action sheet invokes pin and exposes reaction actions', (tester) async {
    var pinCalls = 0;
    await tester.pumpWidget(MaterialApp(
      home: Builder(builder: (context) => Scaffold(
        body: TextButton(
          onPressed: () => showMessageActions(
            context,
            message: {'id': 'm1', 'body': 'رسالة'},
            currentUserId: 'u1',
            canDelete: false,
            onDelete: () async {},
            onReact: (emoji, remove) async {},
            onPin: () async { pinCalls++; },
            onSaveMemory: () async {},
          ),
          child: const Text('فتح الإجراءات'),
        ),
      )),
    ));

    await tester.tap(find.text('فتح الإجراءات'));
    await tester.pumpAndSettle();
    expect(find.byIcon(Icons.push_pin_outlined), findsOneWidget);
    expect(find.text('تثبيت الرسالة'), findsOneWidget);
    expect(find.text('حفظ في الذكريات الخاصة'), findsOneWidget);
    await tester.tap(find.text('تثبيت الرسالة'));
    await tester.pumpAndSettle();
    expect(pinCalls, 1);
  });

  testWidgets('message action sheet exposes quick reactions and invokes selection', (tester) async {
    final calls = <(String, bool)>[];
    await tester.pumpWidget(MaterialApp(
      home: Builder(builder: (context) => Scaffold(
        body: TextButton(
          onPressed: () => showMessageActions(
            context,
            message: {'id': 'quick-react', 'body': 'رسالة'},
            currentUserId: 'u1',
            canDelete: false,
            onDelete: () async {},
            onReact: (emoji, remove) async => calls.add((emoji, remove)),
          ),
          child: const Text('فتح الإجراءات'),
        ),
      )),
    ));
    await tester.tap(find.text('فتح الإجراءات'));
    await tester.pumpAndSettle();
    expect(find.text('🔥'), findsOneWidget);
    await tester.tap(find.text('🔥'));
    await tester.pumpAndSettle();
    expect(calls, [('🔥', false)]);
  });

  test('media duration formatter supports minute and hour lengths', () {
    expect(formatBarqMediaDuration(const Duration(seconds: 0)), '00:00');
    expect(formatBarqMediaDuration(const Duration(minutes: 2, seconds: 9)), '02:09');
    expect(formatBarqMediaDuration(const Duration(hours: 1, minutes: 3, seconds: 5)), '1:03:05');
  });

  test('message links extract only unique safe web URLs and normalize www links', () {
    final links = extractBarqLinks(
      'زور https://example.com/path، ثم www.openai.com وبعدها https://example.com/path',
    );
    expect(links, [
      Uri.parse('https://example.com/path'),
      Uri.parse('https://www.openai.com'),
    ]);
  });

  test('message link extraction ignores non-web schemes', () {
    expect(extractBarqLinks('javascript:alert(1) file:///tmp/a https://safe.example'), [
      Uri.parse('https://safe.example'),
    ]);
  });

  testWidgets('conversation summary waits for explicit consent before sending messages', (tester) async {
    var requests = 0;
    await tester.pumpWidget(MaterialApp(
      home: Builder(builder: (context) => Scaffold(
        body: TextButton(
          onPressed: () => showDialog<void>(
            context: context,
            builder: (_) => BarqConversationSummaryDialog(
              loadSummary: () async {
                requests += 1;
                return {'summary': 'ملخص اختباري', 'messageCount': 3};
              },
            ),
          ),
          child: const Text('فتح الملخص'),
        ),
      )),
    ));

    await tester.tap(find.text('فتح الملخص'));
    await tester.pumpAndSettle();
    expect(requests, 0);
    expect(find.text('إنشاء الملخص'), findsOneWidget);

    await tester.tap(find.text('إنشاء الملخص'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 50));
    await tester.pump();
    expect(requests, 1);
    expect(find.text('ملخص اختباري'), findsOneWidget);
  });

  testWidgets('conversation tools sheet exposes chat tools outside app settings', (tester) async {
    var selectedTool = '';
    await tester.pumpWidget(MaterialApp(
      home: Builder(builder: (context) => Scaffold(
        body: TextButton(
          onPressed: () => showBarqConversationTools(context, [
            BarqConversationTool(
              icon: Icons.search,
              title: 'البحث في المحادثة',
              subtitle: 'ابحث داخل الرسائل',
              onTap: () => selectedTool = 'search',
            ),
            BarqConversationTool(
              icon: Icons.push_pin_outlined,
              title: 'الرسائل المثبتة',
              subtitle: 'عرض الرسائل المثبتة',
              onTap: () => selectedTool = 'pinned',
            ),
          ]),
          child: const Text('فتح أدوات المحادثة'),
        ),
      )),
    ));

    await tester.tap(find.text('فتح أدوات المحادثة'));
    await tester.pumpAndSettle();
    expect(find.text('أدوات المحادثة'), findsOneWidget);
    expect(find.text('البحث في المحادثة'), findsOneWidget);
    expect(find.text('الرسائل المثبتة'), findsOneWidget);

    await tester.tap(find.text('الرسائل المثبتة'));
    await tester.pumpAndSettle();
    expect(selectedTool, 'pinned');
  });

  test('private and group message text share the server 5000-character limit', () {
    expect(isBarqMessageTextAllowed('رسالة قصيرة'), isTrue);
    expect(isBarqMessageTextAllowed('  رسالة قصيرة  '), isTrue);
    expect(isBarqMessageTextAllowed(''), isFalse);
    expect(isBarqMessageTextAllowed('   '), isFalse);
    expect(isBarqMessageTextAllowed(List.filled(5000, 'س').join()), isTrue);
    expect(isBarqMessageTextAllowed(List.filled(5001, 'س').join()), isFalse);
  });

  test('translation failures become retryable after a cooldown', () {
    final now = DateTime.utc(2026, 11, 21, 12);
    final retryAfter = {'message-1': now.add(const Duration(minutes: 1))};
    expect(barqTranslationRetryAllowed('message-1', retryAfter, now: now), isFalse);
    expect(barqTranslationRetryAllowed('message-1', retryAfter,
        now: now.add(const Duration(minutes: 1))), isTrue);
    expect(barqTranslationRetryAllowed('message-2', retryAfter, now: now), isTrue);
    expect(barqTranslationRetryAllowed('', retryAfter, now: now), isFalse);
  });

  test('audio transcription enforces the worker two-megabyte limit', () {
    expect(isBarqTranscriptionSizeAllowed(0), isFalse);
    expect(isBarqTranscriptionSizeAllowed(1), isTrue);
    expect(isBarqTranscriptionSizeAllowed(2 * 1024 * 1024), isTrue);
    expect(isBarqTranscriptionSizeAllowed(2 * 1024 * 1024 + 1), isFalse);
  });


  test('SPARK media extensions map to exact supported MIME types', () {
    expect(barqSparkMediaContentType('jpg'), 'image/jpeg');
    expect(barqSparkMediaContentType('.JPEG'), 'image/jpeg');
    expect(barqSparkMediaContentType('png'), 'image/png');
    expect(barqSparkMediaContentType('webp'), 'image/webp');
    expect(barqSparkMediaContentType('gif'), 'image/gif');
    expect(barqSparkMediaContentType('mp4'), 'video/mp4');
    expect(barqSparkMediaContentType('m4v'), 'video/mp4');
    expect(barqSparkMediaContentType('webm'), 'video/webm');
    expect(barqSparkMediaContentType('MOV'), 'video/quicktime');
    expect(barqSparkMediaContentType('exe'), isNull);
    expect(barqSparkMediaContentType(''), isNull);
  });

  test('gallery media filenames retain the real extension when asset titles omit it', () {
    expect(
      barqMediaPickerFileName(title: 'IMG_20261122', path: '/cache/IMG_20261122.jpg', fallbackExtension: 'jpg'),
      'IMG_20261122.jpg',
    );
    expect(
      barqMediaPickerFileName(title: 'clip', path: '/cache/clip.mp4', fallbackExtension: 'mp4'),
      'clip.mp4',
    );
    expect(
      barqMediaPickerFileName(title: 'already.png', path: '/cache/image.jpg', fallbackExtension: 'jpg'),
      'already.png',
    );
    expect(
      barqMediaPickerFileName(title: '', path: '/cache/video.mp4', fallbackExtension: 'mp4'),
      'barq_media.mp4',
    );
    expect(
      barqMediaPickerFileName(title: 'image', path: '/cache/image', fallbackExtension: '.png'),
      'image.png',
    );
  });

  test('SPARK media client size limit rejects empty and oversized files', () {
    expect(isBarqSparkMediaSizeAllowed(0), isFalse);
    expect(isBarqSparkMediaSizeAllowed(1), isTrue);
    expect(isBarqSparkMediaSizeAllowed(60 * 1024 * 1024), isTrue);
    expect(isBarqSparkMediaSizeAllowed(60 * 1024 * 1024 + 1), isFalse);
  });


  test('private memory photo uploads continue after an individual failure', () async {
    final attempted = <String>[];
    final photos = [
      {'name': 'one.jpg', 'bytes': <int>[1], 'contentType': 'image/jpeg'},
      {'name': 'two.png', 'bytes': <int>[2], 'contentType': 'image/png'},
      {'name': 'three.webp', 'bytes': <int>[3], 'contentType': 'image/webp'},
    ];

    final failures = await uploadPrivateMemoryPhotosSequentially(
      memoryId: 'memory-1',
      photos: photos,
      upload: ({
        required String memoryId,
        required List<int> bytes,
        required String fileName,
        required String contentType,
      }) async {
        attempted.add(fileName);
        if (fileName == 'two.png') throw Exception('simulated upload failure');
      },
    );

    expect(attempted, ['one.jpg', 'two.png', 'three.webp']);
    expect(failures, ['two.png']);
  });

  test('private memory photo uploads enforce byte limits and image MIME types', () async {
    final attempted = <String>[];
    final failures = await uploadPrivateMemoryPhotosSequentially(
      memoryId: 'memory-guard-1',
      photos: [
        {'name': 'empty.jpg', 'bytes': <int>[], 'contentType': 'image/jpeg'},
        {
          'name': 'oversized.jpg',
          'bytes': List<int>.filled(4 * 1024 * 1024 + 1, 0),
          'contentType': 'image/jpeg',
        },
        {'name': 'vector.svg', 'bytes': <int>[1, 2], 'contentType': 'image/svg+xml'},
        {'name': 'valid.png', 'bytes': <int>[3, 4], 'contentType': ' IMAGE/PNG '},
      ],
      upload: ({
        required String memoryId,
        required List<int> bytes,
        required String fileName,
        required String contentType,
      }) async {
        attempted.add('$fileName:$contentType');
      },
    );

    expect(attempted, ['valid.png:image/png']);
    expect(failures, ['empty.jpg', 'oversized.jpg', 'vector.svg']);
    expect(isBarqPrivateMemoryPhotoContentTypeAllowed('image/jpeg'), isTrue);
    expect(isBarqPrivateMemoryPhotoContentTypeAllowed(' IMAGE/WEBP '), isTrue);
    expect(isBarqPrivateMemoryPhotoContentTypeAllowed('image/gif'), isFalse);
    expect(isBarqPrivateMemoryPhotoContentTypeAllowed('image/svg+xml'), isFalse);
    expect(isBarqPrivateMemoryPhotoContentTypeAllowed('application/octet-stream'), isFalse);
  });

  test('picked attachment bytes prefer memory and safely fall back to a file path', () async {
    final directory = await Directory.systemTemp.createTemp('barq-picked-file-');
    try {
      final file = File('${directory.path}/attachment.jpg');
      await file.writeAsBytes([9, 8, 7]);

      final inMemory = PlatformFile(
        name: 'memory.jpg',
        size: 2,
        bytes: Uint8List.fromList([1, 2]),
        path: file.path,
      );
      final onDisk = PlatformFile(
        name: 'disk.jpg',
        size: 3,
        path: file.path,
      );
      final missing = PlatformFile(name: 'missing.jpg', size: 0);

      expect(await readBarqPickedFileBytes(inMemory), [1, 2]);
      expect(await readBarqPickedFileBytes(onDisk), [9, 8, 7]);
      await expectLater(
        readBarqPickedFileBytes(missing),
        throwsA(isA<Exception>()),
      );
    } finally {
      await directory.delete(recursive: true);
    }
  });

  test('private memory photo uploads read file paths one at a time', () async {
    final directory = await Directory.systemTemp.createTemp('barq-memory-');
    try {
      final file = File('${directory.path}/private.jpg');
      await file.writeAsBytes([1, 2, 3, 4]);
      final attempted = <List<int>>[];
      final failures = await uploadPrivateMemoryPhotosSequentially(
        memoryId: 'memory-lazy-1',
        photos: [
          {'path': file.path, 'size': 4, 'name': 'private.jpg', 'contentType': 'image/jpeg'},
        ],
        upload: ({
          required String memoryId,
          required List<int> bytes,
          required String fileName,
          required String contentType,
        }) async {
          attempted.add(List<int>.from(bytes));
        },
      );
      expect(failures, isEmpty);
      expect(attempted, [[1, 2, 3, 4]]);
    } finally {
      await directory.delete(recursive: true);
    }
  });

  testWidgets('private memory load error explains retry instead of showing an empty vault', (tester) async {
    var retried = false;
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: PrivateMemoryLoadError(onRetry: () => retried = true),
        ),
      ),
    );

    expect(find.text('تعذر تحميل ذكرياتك'), findsOneWidget);
    expect(find.textContaining('لم نحذف ذكرياتك المحفوظة.'), findsOneWidget);
    await tester.tap(find.text('إعادة المحاولة'));
    expect(retried, isTrue);
  });

  testWidgets('private memory photo gallery shows a safe empty state without paging', (tester) async {
    await tester.pumpWidget(
      const MaterialApp(
        home: Scaffold(
          body: SizedBox(
            height: 240,
            child: PrivateMemoryPhotoGallery(media: []),
          ),
        ),
      ),
    );

    expect(find.byIcon(Icons.photo_library_outlined), findsOneWidget);
    expect(find.byType(PageView), findsNothing);
    expect(find.textContaining('/'), findsNothing);
  });

  testWidgets('private memory photo gallery pages through multiple zoomable photos', (tester) async {
    final photos = [
      {'attachmentId': 'owner-1/private-memories/photo-1'},
      {'attachmentId': 'owner-1/private-memories/photo-2'},
      {'attachmentId': 'owner-1/private-memories/photo-3'},
    ];
    var visiblePage = 0;

    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: SizedBox(
            height: 360,
            child: PrivateMemoryPhotoGallery(
              media: photos,
              onPageChanged: (page) => visiblePage = page,
            ),
          ),
        ),
      ),
    );
    await tester.pump();

    expect(find.byType(PageView), findsOneWidget);
    expect(find.byType(InteractiveViewer), findsWidgets);
    expect(visiblePage, 0);
    expect(find.text('1 / 3'), findsOneWidget);

    await tester.drag(find.byType(PageView), const Offset(-700, 0));
    await tester.pumpAndSettle();
    expect(visiblePage, 1);
    expect(find.text('2 / 3'), findsOneWidget);
  });


  test('group offline queue reconciles only the exact accepted message', () {
    final queued = [
      {'id': 'g-1', 'group_id': 'room-1', 'sender_id': 'me', 'body': 'hello'},
      {'id': 'g-2', 'group_id': 'room-1', 'sender_id': 'me', 'body': 'keep'},
    ];
    final accepted = [
      {'id': 'g-1', 'group_id': 'room-1', 'sender_id': 'me', 'body': 'hello'},
    ];
    expect(barqGroupOfflineItemsNotOnServerPage(queued, accepted), [queued.last]);
    expect(barqGroupOfflineMessageMatches(queued.first, {...accepted.first, 'body': 'changed'}), isFalse);
    expect(barqGroupOfflineItemsNotOnServerPage(queued, []), queued);
  });

  test('server-accepted optimistic messages remain visible without a refetch', () {
    final pending = [
      {'id': 'm1', 'body': 'hello', 'is_sending': true},
      {'id': 'm2', 'body': 'later', 'is_sending': true},
    ];
    final accepted = barqMarkMessageAccepted(pending, 'm1');
    expect(accepted[0]['is_sending'], isFalse);
    expect(accepted[1]['is_sending'], isTrue);
    expect(accepted[0]['body'], 'hello');
    expect(pending[0]['is_sending'], isTrue);
  });

  test('realtime home refresh updates only the resource affected by the event', () {
    expect(barqRealtimeHomeResources('message'), {'friends'});
    expect(barqRealtimeHomeResources('group_message'), {'groups'});
    expect(barqRealtimeHomeResources('status_update'), {'statuses'});
    expect(barqRealtimeHomeResources('unknown'), isEmpty);
  });

  test('offline refresh retries back off and recover to the fast interval', () {
    expect(barqRefreshRetryDelay(0), const Duration(seconds: 2));
    expect(barqRefreshRetryDelay(1), const Duration(seconds: 4));
    expect(barqRefreshRetryDelay(2), const Duration(seconds: 8));
    expect(barqRefreshRetryDelay(3), const Duration(seconds: 16));
    expect(barqRefreshRetryDelay(4), const Duration(seconds: 30));
    expect(barqRefreshRetryDelay(99), const Duration(seconds: 30));
    expect(barqRefreshRetryDelay(-1), const Duration(seconds: 2));
  });

  test('BARQ has exactly the four approved visual identities', () {
    expect(BarqIdentity.values, [
      BarqIdentity.blueLightning,
      BarqIdentity.butterfly,
      BarqIdentity.purpleShadow,
      BarqIdentity.skyJewel,
    ]);
    expect(BarqIdentity.label(BarqIdentity.blueLightning), 'البرق الأزرق');
    expect(BarqIdentity.label(BarqIdentity.butterfly), 'الفراشة');
    expect(BarqIdentity.label(BarqIdentity.purpleShadow), 'الظل البنفسجي');
    expect(BarqIdentity.label(BarqIdentity.skyJewel), 'الجوهرة السماوية');
  });

  test('only blue lightning and butterfly ship bundled; premium identities require download', () {
    expect(BarqIdentity.blueLightning.isBundled, isTrue);
    expect(BarqIdentity.butterfly.isBundled, isTrue);
    expect(BarqIdentity.purpleShadow.isBundled, isFalse);
    expect(BarqIdentity.skyJewel.isBundled, isFalse);
    expect(BarqIdentity.blueLightning.isAvailable, isTrue);
    expect(BarqIdentity.butterfly.isAvailable, isTrue);
    BarqIdentity.downloadedPackages.clear();
    expect(BarqIdentity.purpleShadow.isAvailable, isFalse);
    expect(BarqIdentity.skyJewel.isAvailable, isFalse);
  });

  test('BARQ identity palettes keep four distinct readable theme foundations', () {
    double contrastRatio(Color first, Color second) {
      final a = first.computeLuminance();
      final b = second.computeLuminance();
      final lighter = a > b ? a : b;
      final darker = a > b ? b : a;
      return (lighter + 0.05) / (darker + 0.05);
    }

    final palettes = BarqIdentity.values
        .map(BarqIdentityPalette.forIdentity)
        .toList();
    expect(BarqIdentity.values, hasLength(4));
    expect(palettes.map((p) => p.background).toSet().length, 4);
    expect(palettes.map((p) => p.primary).toSet().length, 4);
    for (final palette in palettes) {
      expect(palette.text, isNot(palette.background));
      expect(palette.primary, isNot(palette.background));
      expect(palette.secondary, isNot(palette.surface));
      expect(contrastRatio(palette.text, palette.background), greaterThanOrEqualTo(7));
      expect(contrastRatio(palette.text, palette.surface), greaterThanOrEqualTo(7));
      expect(contrastRatio(palette.mutedText, palette.surface), greaterThanOrEqualTo(4.5));
      expect(contrastRatio(palette.primary, palette.surface), greaterThanOrEqualTo(4.5));
    }
    final blue = BarqIdentityPalette.forIdentity(BarqIdentity.blueLightning);
    expect(blue.primary, const Color(0xFF168BFF));
    expect(blue.secondary, const Color(0xFFD6AD55));
    expect(blue.background, const Color(0xFF090909));
    expect(blue.surface, const Color(0xFF171717));
  });

  test('FCM token normalization trims valid tokens and rejects invalid values', () {
    expect(normalizeBarqFcmToken('  fcm-token-123  '), 'fcm-token-123');
    expect(normalizeBarqFcmToken(null), isNull);
    expect(normalizeBarqFcmToken(''), isNull);
    expect(normalizeBarqFcmToken('   '), isNull);
    expect(normalizeBarqFcmToken('token with spaces'), isNull);
    expect(normalizeBarqFcmToken(List.filled(4097, 'x').join()), isNull);
    expect(normalizeBarqFcmToken(List.filled(4096, 'x').join()), hasLength(4096));
  });

  test('foreground push uses generic labels and respects category preferences', () {
    expect(
      barqForegroundPushLabel(
        {'type': 'direct_message', 'body': 'secret message', 'sender': 'Private Name'},
        {'messages': true},
      ),
      'وصلتك رسالة جديدة',
    );
    expect(
      barqForegroundPushLabel({'type': 'group_message', 'body': 'secret'}, {'groups': true}),
      'وصلتك رسالة جديدة في مجموعة',
    );
    expect(
      barqForegroundPushLabel({'type': 'status_update', 'body': 'private'}, {'statuses': true}),
      'هناك لحظة جديدة في SPARK',
    );
    expect(barqForegroundPushLabel({'type': 'direct_message'}, {'messages': false}), isNull);
    expect(barqForegroundPushLabel({'type': 'group_message'}, {'groups': false}), isNull);
    expect(barqForegroundPushLabel({'type': 'status_update'}, {'statuses': false}), isNull);
    expect(barqForegroundPushLabel({'type': 'direct_message', 'ephemeral': true}, {'messages': true}), isNull);
    expect(barqForegroundPushLabel({'type': 'group_message', 'temporary': 'true'}, {'groups': true}), isNull);
    expect(barqForegroundPushLabel({'type': 'unknown'}, {}), isNull);
  });

  test('FCM logout revocation runs only with session and valid token', () async {
    String? revoked;
    final success = await revokeBarqFcmTokenSafely(
      authToken: 'session-token',
      fcmToken: '  device-token  ',
      revoke: (value) async { revoked = value; },
    );
    expect(success, isTrue);
    expect(revoked, 'device-token');

    revoked = null;
    final noSession = await revokeBarqFcmTokenSafely(
      authToken: null,
      fcmToken: 'device-token',
      revoke: (value) async { revoked = value; },
    );
    expect(noSession, isFalse);
    expect(revoked, isNull);

    final invalidToken = await revokeBarqFcmTokenSafely(
      authToken: 'session-token',
      fcmToken: 'invalid token',
      revoke: (value) async { revoked = value; },
    );
    expect(invalidToken, isFalse);
    expect(revoked, isNull);

    final networkFailure = await revokeBarqFcmTokenSafely(
      authToken: 'session-token',
      fcmToken: 'device-token',
      revoke: (_) async { throw Exception('offline'); },
    );
    expect(networkFailure, isFalse);
  });

  test('FCM registration requires authorized or provisional notification permission', () {
    expect(barqCanRegisterFcmToken(AuthorizationStatus.authorized), isTrue);
    expect(barqCanRegisterFcmToken(AuthorizationStatus.provisional), isTrue);
    expect(barqCanRegisterFcmToken(AuthorizationStatus.denied), isFalse);
    expect(barqCanRegisterFcmToken(AuthorizationStatus.notDetermined), isFalse);
  });


  testWidgets('older Android image cache remains bounded to the approved BARQ limits', (tester) async {
    configureBarqImageCache();

    final cache = PaintingBinding.instance.imageCache;
    expect(cache.maximumSize, barqImageCacheMaxEntries);
    expect(cache.maximumSizeBytes, barqImageCacheMaxBytes);
    expect(barqImageCacheMaxEntries, 80);
    expect(barqImageCacheMaxBytes, 32 * 1024 * 1024);
  });

  test('forwarding media keeps its caption and never treats attachment JSON as text', () {
    final attachmentMessage = {
      'body': jsonEncode({
        'type': 'attachment',
        'attachmentId': 'media-123',
        'fileName': 'photo.jpg',
        'contentType': 'image/jpeg',
        'caption': 'صورة من الرحلة',
      }),
    };
    expect(barqMessageTextContent(attachmentMessage), 'صورة من الرحلة');

    expect(
      barqMessageTextContent({'body': 'رسالة نصية عادية'}),
      'رسالة نصية عادية',
    );
    expect(
      barqMessageTextContent({
        'local_attachment': {'caption': 'تعليق محلي أثناء الإرسال'},
      }),
      'تعليق محلي أثناء الإرسال',
    );
  });


}
