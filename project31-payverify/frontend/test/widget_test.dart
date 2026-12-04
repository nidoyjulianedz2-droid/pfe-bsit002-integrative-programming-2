// UI-10..UI-14: widget/state tests for login and the submission form.
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:payverify_web/core/api_client.dart';
import 'package:payverify_web/core/session.dart';
import 'package:payverify_web/main.dart';
import 'package:payverify_web/screens/submit_form.dart';

Widget host(Widget child) => MaterialApp(home: Scaffold(body: SingleChildScrollView(child: child)));

void main() {
  testWidgets('UI-10 login: empty fields show validation messages and no request is sent', (tester) async {
    var calls = 0;
    final session = Session(ApiClient(baseUrl: 'https://api.test', client: MockClient((_) async {
      calls++;
      return http.Response('{}', 200);
    })));
    await tester.pumpWidget(PayVerifyApp(session: session));
    await tester.tap(find.text('Sign in'));
    await tester.pump();
    expect(find.text('Enter your username'), findsOneWidget);
    expect(find.text('Enter your password'), findsOneWidget);
    expect(calls, 0);
  });

  testWidgets('UI-11 login: wrong credentials show a generic error', (tester) async {
    final session = Session(ApiClient(
      baseUrl: 'https://api.test',
      client: MockClient((_) async => http.Response(jsonEncode({'error': {'code': 'INVALID_CREDENTIALS', 'message': 'x'}}), 401)),
    ));
    await tester.pumpWidget(PayVerifyApp(session: session));
    await tester.enterText(find.widgetWithText(TextFormField, 'Username'), 'student1');
    await tester.enterText(find.widgetWithText(TextFormField, 'Password'), 'wrong');
    await tester.tap(find.text('Sign in'));
    await tester.pumpAndSettle();
    expect(find.text('Incorrect username or password.'), findsOneWidget);
  });

  testWidgets('UI-12 submit form: client validation blocks an invalid submission', (tester) async {
    var calls = 0;
    final api = ApiClient(baseUrl: 'https://api.test', client: MockClient((_) async {
      calls++;
      return http.Response('{}', 201);
    }));
    await tester.pumpWidget(host(SubmitForm(api: api, onSubmitted: (_) {})));
    await tester.enterText(find.byKey(const Key('referenceField')), 'bad');
    await tester.enterText(find.byKey(const Key('amountField')), '0.50');
    await tester.ensureVisible(find.byKey(const Key('submitButton')));
    await tester.tap(find.byKey(const Key('submitButton')));
    await tester.pump();
    expect(find.text('Reference must be 8 to 30 characters'), findsOneWidget);
    expect(find.text('Amount must be between PHP 1.00 and PHP 200,000.00'), findsOneWidget);
    expect(find.text('Choose a payment channel'), findsOneWidget);
    expect(calls, 0);
  });

  testWidgets('UI-13 app shell: student role sees the submission screen with an empty state', (tester) async {
    final client = MockClient((req) async {
      if (req.url.path.endsWith('/auth/login')) {
        return http.Response(jsonEncode({
          'accessToken': 't',
          'user': {'id': 'u1', 'displayName': 'Student One', 'role': 'STUDENT'}
        }), 200);
      }
      return http.Response(jsonEncode({'items': []}), 200);
    });
    final session = Session(ApiClient(baseUrl: 'https://api.test', client: client));
    await session.login('student1', 'pw');
    tester.view.physicalSize = const Size(1280, 900);
    tester.view.devicePixelRatio = 1.0;
    addTearDown(tester.view.reset);
    await tester.pumpWidget(PayVerifyApp(session: session));
    await tester.pumpAndSettle();
    expect(find.text('Submit a payment reference'), findsOneWidget);
    expect(find.text('No submissions yet. Submit your first payment reference.'), findsOneWidget);
  });

  testWidgets('UI-14 narrow layout (390 px) renders the same student workflow without overflow', (tester) async {
    final client = MockClient((req) async {
      if (req.url.path.endsWith('/auth/login')) {
        return http.Response(jsonEncode({
          'accessToken': 't',
          'user': {'id': 'u1', 'displayName': 'Student One', 'role': 'STUDENT'}
        }), 200);
      }
      return http.Response(jsonEncode({'items': []}), 200);
    });
    final session = Session(ApiClient(baseUrl: 'https://api.test', client: client));
    await session.login('student1', 'pw');
    tester.view.physicalSize = const Size(390, 844);
    tester.view.devicePixelRatio = 1.0;
    addTearDown(tester.view.reset);
    await tester.pumpWidget(PayVerifyApp(session: session));
    await tester.pumpAndSettle();
    expect(find.text('Submit a payment reference'), findsOneWidget);
    expect(tester.takeException(), isNull);
  });
}
