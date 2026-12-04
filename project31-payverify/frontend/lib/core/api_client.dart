import 'dart:async';
import 'dart:convert';
import 'dart:math';

import 'package:http/http.dart' as http;

/// UI-relevant error categories. Every screen maps these to a clear message.
enum ApiErrorKind {
  validation,
  unauthenticated,
  sessionExpired,
  forbidden,
  notFound,
  conflict,
  rateLimited,
  network,
  timeout,
  server,
  unknown,
}

class ApiException implements Exception {
  ApiException(
    this.kind,
    this.message, {
    this.code,
    this.fields = const {},
    this.correlationId,
    this.statusCode,
  });

  final ApiErrorKind kind;
  final String message;
  final String? code;
  final Map<String, String> fields;
  final String? correlationId;
  final int? statusCode;

  /// Message safe to show to the user; server errors include only the correlation id.
  String get userMessage => correlationId != null && kind == ApiErrorKind.server
      ? '$message (Reference: $correlationId)'
      : message;

  @override
  String toString() => 'ApiException($kind, $code, $statusCode)';
}

/// Thin HTTP client for the PayVerify API.
/// The access token is kept in memory only (not localStorage), so a page reload signs the user out.
class ApiClient {
  ApiClient({
    required this.baseUrl,
    http.Client? client,
    this.timeout = const Duration(seconds: 10),
  }) : _http = client ?? http.Client();

  final String baseUrl;
  final http.Client _http;
  final Duration timeout;
  String? _token;

  /// Called when an authenticated request gets 401 (expired or revoked session).
  void Function(ApiException e)? onAuthLost;

  set token(String? value) => _token = value;
  bool get hasToken => _token != null;

  Future<dynamic> get(String path) => _send('GET', path);

  Future<dynamic> post(String path, [Object? body, Map<String, String>? headers]) =>
      _send('POST', path, body: body, headers: headers);

  Future<dynamic> _send(String method, String path,
      {Object? body, Map<String, String>? headers}) async {
    final uri = Uri.parse('$baseUrl$path');
    final hadToken = _token != null;
    final request = http.Request(method, uri)
      ..headers.addAll({
        'accept': 'application/json',
        if (body != null) 'content-type': 'application/json',
        if (_token != null) 'authorization': 'Bearer $_token',
        ...?headers,
      });
    if (body != null) request.body = jsonEncode(body);

    http.Response res;
    try {
      final streamed = await _http.send(request).timeout(timeout);
      res = await http.Response.fromStream(streamed).timeout(timeout);
    } on TimeoutException {
      throw ApiException(ApiErrorKind.timeout,
          'The server is taking too long to respond. Please try again.');
    } on http.ClientException {
      throw ApiException(ApiErrorKind.network,
          'Cannot reach the server. Check your connection and try again.');
    }

    if (res.statusCode >= 200 && res.statusCode < 300) {
      return res.body.isEmpty ? null : jsonDecode(res.body);
    }
    final error = _parseError(res);
    if (error.statusCode == 401 && hadToken) onAuthLost?.call(error);
    throw error;
  }

  ApiException _parseError(http.Response res) {
    String? code;
    String? message;
    String? correlationId;
    var fields = <String, String>{};
    try {
      final decoded = jsonDecode(res.body);
      final err = decoded is Map<String, dynamic> ? decoded['error'] : null;
      if (err is Map<String, dynamic>) {
        code = err['code'] as String?;
        message = err['message'] as String?;
        correlationId = err['correlationId'] as String?;
        final f = err['fields'];
        if (f is Map) {
          fields = f.map((k, v) => MapEntry(k.toString(), v.toString()));
        }
      }
    } catch (_) {
      // Non-JSON error body: fall through to generic messages.
    }
    correlationId ??= res.headers['x-correlation-id'];
    final status = res.statusCode;
    final ApiErrorKind kind;
    if (status == 400 || status == 413 || status == 415 || status == 422) {
      kind = ApiErrorKind.validation;
    } else if (status == 401) {
      kind = code == 'TOKEN_EXPIRED'
          ? ApiErrorKind.sessionExpired
          : ApiErrorKind.unauthenticated;
    } else if (status == 403) {
      kind = ApiErrorKind.forbidden;
    } else if (status == 404) {
      kind = ApiErrorKind.notFound;
    } else if (status == 409) {
      kind = ApiErrorKind.conflict;
    } else if (status == 429) {
      kind = ApiErrorKind.rateLimited;
    } else if (status >= 500) {
      kind = ApiErrorKind.server;
    } else {
      kind = ApiErrorKind.unknown;
    }
    return ApiException(
      kind,
      message ??
          (kind == ApiErrorKind.server
              ? 'Something went wrong on the server.'
              : 'The request could not be completed.'),
      code: code,
      fields: fields,
      correlationId: correlationId,
      statusCode: status,
    );
  }
}

/// RFC 4122 version-4 UUID from a cryptographically secure source (used as Idempotency-Key).
String newUuidV4() {
  final rnd = Random.secure();
  final b = List<int>.generate(16, (_) => rnd.nextInt(256));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  String hex(int i) => b[i].toRadixString(16).padLeft(2, '0');
  final h = List.generate(16, hex).join();
  return '${h.substring(0, 8)}-${h.substring(8, 12)}-${h.substring(12, 16)}-${h.substring(16, 20)}-${h.substring(20)}';
}
