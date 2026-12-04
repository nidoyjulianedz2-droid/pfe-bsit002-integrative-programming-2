/// Client-side validation that mirrors backend/src/domain/validation.js.
/// It gives early feedback only; the server's 422 response is authoritative.
class Validators {
  static final RegExp _refPattern = RegExp(r'^[A-Z0-9][A-Z0-9-]{6,28}[A-Z0-9]$');
  static final RegExp _amountPattern = RegExp(r'^\d{1,9}(\.\d{1,2})?$');

  static const int amountMinCentavos = 100;
  static const int amountMaxCentavos = 20000000;
  static const int maxPaymentAgeDays = 90;

  static String normalizeReference(String raw) => raw.trim().toUpperCase();

  static String? reference(String? raw) {
    final v = normalizeReference(raw ?? '');
    if (v.isEmpty) return 'Reference is required';
    if (v.length < 8 || v.length > 30) return 'Reference must be 8 to 30 characters';
    if (!_refPattern.hasMatch(v) || v.contains('--')) {
      return 'Use letters, digits and single hyphens only';
    }
    if (RegExp(r'[0-9]').allMatches(v).length < 4) {
      return 'Reference must contain at least 4 digits';
    }
    return null;
  }

  /// "1,500.50" -> 150050. Returns null if the text is not a valid amount.
  static int? parseAmountToCentavos(String raw) {
    final s = raw.trim().replaceAll(',', '');
    if (!_amountPattern.hasMatch(s)) return null;
    final parts = s.split('.');
    final pesos = int.parse(parts[0]);
    final cents = parts.length > 1 ? int.parse(parts[1].padRight(2, '0')) : 0;
    return pesos * 100 + cents;
  }

  static String? amount(String? raw) {
    if (raw == null || raw.trim().isEmpty) return 'Amount is required';
    final c = parseAmountToCentavos(raw);
    if (c == null) return 'Enter an amount like 1500 or 1,500.00';
    if (c < amountMinCentavos || c > amountMaxCentavos) {
      return 'Amount must be between PHP 1.00 and PHP 200,000.00';
    }
    return null;
  }

  /// Today's date in Philippine time (UTC+8), as a UTC-midnight DateTime.
  static DateTime manilaToday([DateTime? now]) {
    final m = (now ?? DateTime.now()).toUtc().add(const Duration(hours: 8));
    return DateTime.utc(m.year, m.month, m.day);
  }

  static String? paidOn(DateTime? date, {DateTime? now}) {
    if (date == null) return 'Payment date is required';
    final d = DateTime.utc(date.year, date.month, date.day);
    final today = manilaToday(now);
    if (d.isAfter(today)) return 'Payment date cannot be in the future';
    if (today.difference(d).inDays > maxPaymentAgeDays) {
      return 'Payment date must be within the last $maxPaymentAgeDays days';
    }
    return null;
  }

  static String isoDate(DateTime d) =>
      '${d.year.toString().padLeft(4, '0')}-${d.month.toString().padLeft(2, '0')}-${d.day.toString().padLeft(2, '0')}';
}
