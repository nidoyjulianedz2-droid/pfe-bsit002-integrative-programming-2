import 'package:flutter/material.dart';

import 'config.dart';
import 'core/api_client.dart';
import 'core/session.dart';
import 'screens/login_screen.dart';
import 'screens/staff_screen.dart';
import 'screens/student_screen.dart';
import 'screens/verifier_screen.dart';

void main() {
  final session = Session(ApiClient(baseUrl: AppConfig.apiBaseUrl));
  runApp(PayVerifyApp(session: session));
}

class PayVerifyApp extends StatelessWidget {
  const PayVerifyApp({super.key, required this.session});

  final Session session;

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      title: 'PayVerify - Payment Verification Queue',
      debugShowCheckedModeBanner: false,
      theme: ThemeData(colorSchemeSeed: const Color(0xFF1F5F8B), useMaterial3: true),
      home: ListenableBuilder(
        listenable: session,
        builder: (context, _) {
          final user = session.user;
          if (user == null) return LoginScreen(session: session);
          return AppShell(
            session: session,
            child: switch (user.role) {
              'STUDENT' => StudentScreen(api: session.api),
              'VERIFIER' => VerifierScreen(api: session.api),
              'STAFF' => StaffScreen(api: session.api),
              _ => const Center(child: Text('This role has no screens in this prototype.')),
            },
          );
        },
      ),
    );
  }
}

class AppShell extends StatelessWidget {
  const AppShell({super.key, required this.session, required this.child});

  final Session session;
  final Widget child;

  static const _roleLabels = {'STUDENT': 'Student', 'VERIFIER': 'Cashier / Verifier', 'STAFF': 'Service staff'};

  @override
  Widget build(BuildContext context) {
    final user = session.user!;
    final narrow = MediaQuery.sizeOf(context).width < 600;
    return Scaffold(
      appBar: AppBar(
        title: const Text('PayVerify'),
        actions: [
          if (!narrow)
            Padding(
              padding: const EdgeInsets.symmetric(horizontal: 8),
              child: Center(child: Text('${user.displayName} · ${_roleLabels[user.role] ?? user.role}')),
            ),
          IconButton(
            tooltip: 'Sign out',
            icon: const Icon(Icons.logout),
            onPressed: session.logout,
          ),
        ],
      ),
      body: SafeArea(child: child),
    );
  }
}
