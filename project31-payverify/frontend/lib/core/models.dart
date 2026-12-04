class AppUser {
  AppUser({required this.id, required this.displayName, required this.role});

  factory AppUser.fromJson(Map<String, dynamic> j) => AppUser(
        id: j['id'] as String,
        displayName: j['displayName'] as String,
        role: j['role'] as String,
      );

  final String id;
  final String displayName;
  final String role; // STUDENT | VERIFIER | STAFF
}

class Submission {
  Submission({
    required this.id,
    required this.referenceMasked,
    required this.channel,
    required this.amountCentavos,
    required this.paidOn,
    required this.purpose,
    required this.status,
    required this.version,
    required this.createdAt,
    this.outcome,
    this.reasonCode,
    this.remark,
    this.reference,
    this.duplicateOf,
  });

  factory Submission.fromJson(Map<String, dynamic> j) => Submission(
        id: j['id'] as String,
        referenceMasked: j['referenceMasked'] as String,
        channel: j['channel'] as String,
        amountCentavos: j['amountCentavos'] as int,
        paidOn: j['paidOn'] as String,
        purpose: j['purpose'] as String,
        status: j['status'] as String,
        version: j['version'] as int,
        createdAt: j['createdAt'] as String,
        outcome: j['outcome'] as String?,
        reasonCode: j['reasonCode'] as String?,
        remark: j['remark'] as String?,
        reference: j['reference'] as String?,
        duplicateOf: j['duplicateOf'] as String?,
      );

  final String id;
  final String referenceMasked;
  final String channel;
  final int amountCentavos;
  final String paidOn;
  final String purpose;
  final String status;
  final int version;
  final String createdAt;
  final String? outcome;
  final String? reasonCode;
  final String? remark;

  /// Full reference: present only in the assigned verifier's detail view.
  final String? reference;
  final String? duplicateOf;

  bool get canAcknowledge => status == 'VERIFIED' || status == 'REJECTED';
}

class AlertItem {
  AlertItem({
    required this.id,
    required this.type,
    required this.severity,
    required this.createdAt,
    this.submissionId,
  });

  factory AlertItem.fromJson(Map<String, dynamic> j) => AlertItem(
        id: j['id'] as int,
        type: j['type'] as String,
        severity: j['severity'] as String,
        createdAt: j['createdAt'] as String,
        submissionId: j['submissionId'] as String?,
      );

  final int id;
  final String type;
  final String severity;
  final String createdAt;
  final String? submissionId;
}

class DeadLetter {
  DeadLetter({
    required this.id,
    required this.submissionId,
    required this.notifiedStatus,
    required this.referenceMasked,
    required this.attempts,
    this.lastError,
  });

  factory DeadLetter.fromJson(Map<String, dynamic> j) => DeadLetter(
        id: j['id'] as int,
        submissionId: j['submissionId'] as String,
        notifiedStatus: j['notifiedStatus'] as String,
        referenceMasked: j['referenceMasked'] as String,
        attempts: j['attempts'] as int,
        lastError: j['lastError'] as String?,
      );

  final int id;
  final String submissionId;
  final String notifiedStatus;
  final String referenceMasked;
  final int attempts;
  final String? lastError;
}

const channelLabels = {
  'GCASH': 'GCash',
  'MAYA': 'Maya',
  'BANK_DEPOSIT': 'Bank deposit',
  'ONLINE_BANKING': 'Online banking',
  'OVER_THE_COUNTER': 'Over the counter',
};

const purposeLabels = {
  'TUITION': 'Tuition',
  'MISCELLANEOUS': 'Miscellaneous fees',
  'LABORATORY': 'Laboratory fees',
  'OTHER': 'Other',
};

const rejectionReasons = {
  'REFERENCE_NOT_FOUND': 'Reference not found',
  'AMOUNT_MISMATCH': 'Amount does not match',
  'DATE_MISMATCH': 'Date does not match',
  'CHANNEL_MISMATCH': 'Channel does not match',
  'OTHER': 'Other',
};

const exceptionReasons = {
  'DUPLICATE_REFERENCE': 'Possible duplicate reference',
  'PARTIAL_PAYMENT': 'Partial payment',
  'UNREADABLE_RECORD': 'Payment record unreadable',
  'NEEDS_SUPERVISOR': 'Needs supervisor review',
  'OTHER': 'Other',
};

/// Formats centavos as "PHP 1,500.00" without extra packages.
String formatPhp(int centavos) {
  final pesos = centavos ~/ 100;
  final cents = (centavos % 100).toString().padLeft(2, '0');
  final digits = pesos.toString();
  final buf = StringBuffer();
  for (var i = 0; i < digits.length; i++) {
    if (i > 0 && (digits.length - i) % 3 == 0) buf.write(',');
    buf.write(digits[i]);
  }
  return 'PHP $buf.$cents';
}
