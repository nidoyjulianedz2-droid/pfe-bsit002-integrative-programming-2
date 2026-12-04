/// Build-time configuration. Only NON-SECRET values belong here: everything compiled into a
/// Flutter Web app can be read by anyone who downloads it.
///
///   flutter run -d chrome --web-port 5000 --dart-define=API_BASE_URL=https://localhost:8443
class AppConfig {
  static const String apiBaseUrl = String.fromEnvironment(
    'API_BASE_URL',
    defaultValue: 'https://localhost:8443',
  );
}
