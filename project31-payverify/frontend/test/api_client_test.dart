// UI-05..UI-08: API client maps HTTP outcomes to UI error states and handles session loss.
import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:payverify_web/core/api_client.dart';
import 'package:payverify_web/core/session.dart';

http.Response err(int status, String code, {Map<String, String>? fields}) => http.Response(
      jsonEncode({
        'error': {'code': code, 'message': 'msg $code', 'correlationId': 'cid-123', if (fields != null) 'fields': fields}
      }),
      status,
      headers: {'content-type': 'application/json'},
    );

void main() {
  test('UI-05 maps status codes to error kinds', () async {
    final cases = {
      422: ApiErrorKind.validation,
      403: ApiErrorKind.forbidden,
      404: ApiErrorKind.notFound,
      409: ApiErrorKind.conflict,
      429: ApiErrorKind.rateLimited,
      500: ApiErrorKind.server,
    };
    for (final entry in cases.entries) {
      final api = ApiClient(baseUrl: 'https://api.test', client: MockClient((_) async => err(entry.key, 'X')));
      await expectLater(api.get('/x'), throwsA(isA<ApiException>().having((e) => e.kind, 'kind', entry.value)));
    }
  });

  test('UI-06 validation errors carry field messages; server errors show only a reference code', () async {
    final api = ApiClient(
      baseUrl: 'https://api.test',
      client: MockClient((_) async => err(422, 'VALIDATION_FAILED', fields: {'reference': 'Reference is required'})),
    );
    try {
      await api.post('/api/v1/submissions', {});
      fail('expected exception');
    } on ApiException catch (e) {
      expect(e.fields['reference'], 'Reference is required');
    }
    final api500 = ApiClient(baseUrl: 'https://api.test', client: MockClient((_) async => err(500, 'INTERNAL_ERROR')));
    try {
      await api500.get('/x');
    } on ApiException catch (e) {
      expect(e.userMessage, contains('cid-123'));
    }
  });

  test('UI-07 network failure becomes a network error (not a crash)', () async {
    final api = ApiClient(baseUrl: 'https://api.test', client: MockClient((_) async => throw http.ClientException('XMLHttpRequest error')));
    await expectLater(api.get('/x'), throwsA(isA<ApiException>().having((e) => e.kind, 'kind', ApiErrorKind.network)));
  });

  test('UI-08 expired token signs the user out with a notice; bearer header is sent', () async {
    String? seenAuth;
    var call = 0;
    final client = MockClient((req) async {
      call++;
      if (call == 1) {
        return http.Response(jsonEncode({
          'accessToken': 'tok-abc',
          'user': {'id': 'u1', 'displayName': 'Student One', 'role': 'STUDENT'}
        }), 200);
      }
      seenAuth = req.headers['authorization'];
      return err(401, 'TOKEN_EXPIRED');
    });
    final session = Session(ApiClient(baseUrl: 'https://api.test', client: client));
    await session.login('student1', 'pw');
    expect(session.user?.role, 'STUDENT');
    await expectLater(session.api.get('/api/v1/submissions'), throwsA(isA<ApiException>()));
    expect(seenAuth, 'Bearer tok-abc');
    expect(session.user, isNull);
    expect(session.notice, contains('expired'));
  });

  test('UI-09 newUuidV4 produces RFC 4122 v4 values', () {
    final re = RegExp(r'^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$');
    for (var i = 0; i < 50; i++) {
      expect(re.hasMatch(newUuidV4()), isTrue);
    }
  });
}
