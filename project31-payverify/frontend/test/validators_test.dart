// UI-01..UI-04: client validation mirrors the server rules (same boundaries as backend/test/validation.test.js).
import 'package:flutter_test/flutter_test.dart';
import 'package:payverify_web/core/models.dart';
import 'package:payverify_web/core/validators.dart';

void main() {
  group('reference', () {
    test('UI-01 accepts valid and normalizes case', () {
      expect(Validators.reference(' gc-20261110-0001 '), isNull);
      expect(Validators.normalizeReference(' gc-1 '), 'GC-1');
    });
    test('UI-01 rejects empty, short, long, bad characters, double hyphen, too few digits', () {
      expect(Validators.reference(''), isNotNull);
      expect(Validators.reference('AB12345'), isNotNull); // 7
      expect(Validators.reference('${'A' * 23}12345678'), isNotNull); // 31
      expect(Validators.reference('GC 2026<1110>'), isNotNull);
      expect(Validators.reference('GC--20261110'), isNotNull);
      expect(Validators.reference('ABCDEFG123'), isNotNull);
    });
    test('UI-01 boundaries 8 and 30 are accepted', () {
      expect(Validators.reference('AB123456'), isNull);
      expect(Validators.reference('${'A' * 22}12345678'), isNull);
    });
  });

  group('amount', () {
    test('UI-02 parses to centavos', () {
      expect(Validators.parseAmountToCentavos('1,500.50'), 150050);
      expect(Validators.parseAmountToCentavos('1500'), 150000);
      expect(Validators.parseAmountToCentavos('1500.5'), 150050);
      expect(Validators.parseAmountToCentavos('15.555'), isNull);
      expect(Validators.parseAmountToCentavos('abc'), isNull);
    });
    test('UI-02 boundaries match the server', () {
      expect(Validators.amount('0.99'), isNotNull);
      expect(Validators.amount('1.00'), isNull);
      expect(Validators.amount('200000.00'), isNull);
      expect(Validators.amount('200000.01'), isNotNull);
    });
  });

  group('paidOn (Manila time)', () {
    final now = DateTime.utc(2026, 11, 10, 4); // 12:00 Manila
    test('UI-03 today ok, tomorrow rejected, 90 days ok, 91 days rejected', () {
      expect(Validators.paidOn(DateTime(2026, 11, 10), now: now), isNull);
      expect(Validators.paidOn(DateTime(2026, 11, 11), now: now), isNotNull);
      expect(Validators.paidOn(DateTime(2026, 8, 12), now: now), isNull);
      expect(Validators.paidOn(DateTime(2026, 8, 11), now: now), isNotNull);
    });
    test('UI-03 Manila day boundary', () {
      expect(Validators.manilaToday(DateTime.utc(2026, 11, 9, 23, 30)), DateTime.utc(2026, 11, 10));
    });
  });

  test('UI-04 currency formatting', () {
    expect(formatPhp(150050), 'PHP 1,500.50');
    expect(formatPhp(100), 'PHP 1.00');
    expect(formatPhp(20000000), 'PHP 200,000.00');
  });
}
