import 'package:flutter/foundation.dart';

import 'api_client.dart';
import 'models.dart';

/// Holds the signed-in user. Listens for 401s from the API client and returns to sign-in.
class Session extends ChangeNotifier {
  Session(this.api) {
    api.onAuthLost = _onAuthLost;
  }

  final ApiClient api;
  AppUser? user;

  /// One-time message shown on the sign-in screen (e.g. "session expired").
  String? notice;

  Future<void> login(String username, String password) async {
    final res = await api.post('/api/v1/auth/login', {
      'username': username.trim().toLowerCase(), // usernames are stored in lowercase
      'password': password,
    }) as Map<String, dynamic>;
    api.token = res['accessToken'] as String;
    user = AppUser.fromJson(res['user'] as Map<String, dynamic>);
    notice = null;
    notifyListeners();
  }

  Future<void> logout() async {
    try {
      await api.post('/api/v1/auth/logout');
    } catch (_) {
      // Signing out locally is still correct if the server is unreachable.
    }
    _clear(null);
  }

  void _onAuthLost(ApiException e) {
    _clear(e.kind == ApiErrorKind.sessionExpired
        ? 'Your session expired. Please sign in again.'
        : 'Please sign in again.');
  }

  void _clear(String? message) {
    api.token = null;
    user = null;
    notice = message;
    notifyListeners();
  }
}
