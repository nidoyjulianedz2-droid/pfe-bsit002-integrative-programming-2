import 'package:flutter/material.dart';

import '../core/api_client.dart';
import '../core/models.dart';
import '../core/validators.dart';
import '../widgets/common.dart';

/// Payment reference submission form.
/// Client validation mirrors the server; server 422 field errors are shown under the same fields.
/// One Idempotency-Key is used per submission attempt, so a network retry cannot create a duplicate.
class SubmitForm extends StatefulWidget {
  const SubmitForm({super.key, required this.api, required this.onSubmitted, this.now});

  final ApiClient api;
  final void Function(Submission created) onSubmitted;

  /// Injectable clock for tests.
  final DateTime Function()? now;

  @override
  State<SubmitForm> createState() => _SubmitFormState();
}

class _SubmitFormState extends State<SubmitForm> {
  final _formKey = GlobalKey<FormState>();
  final _reference = TextEditingController();
  final _amount = TextEditingController();
  String? _channel;
  String _purpose = 'TUITION';
  DateTime? _paidOn;
  bool _busy = false;
  String? _formError;
  Map<String, String> _serverErrors = {};
  String _idempotencyKey = newUuidV4();

  DateTime get _now => widget.now?.call() ?? DateTime.now();

  @override
  void dispose() {
    _reference.dispose();
    _amount.dispose();
    super.dispose();
  }

  String? _withServer(String field, String? local) => local ?? _serverErrors[field];

  void _clearServerError(String field) {
    if (_serverErrors.containsKey(field)) setState(() => _serverErrors = {..._serverErrors}..remove(field));
  }

  Future<void> _pickDate() async {
    final today = Validators.manilaToday(_now);
    final picked = await showDatePicker(
      context: context,
      initialDate: _paidOn ?? today,
      firstDate: today.subtract(const Duration(days: Validators.maxPaymentAgeDays)),
      lastDate: today,
      helpText: 'Date of payment',
    );
    if (picked != null) {
      setState(() => _paidOn = picked);
      _clearServerError('paidOn');
    }
  }

  Future<void> _submit() async {
    setState(() {
      _serverErrors = {};
      _formError = null;
    });
    final paidOnError = Validators.paidOn(_paidOn, now: _now);
    final valid = _formKey.currentState!.validate();
    if (!valid || paidOnError != null) {
      setState(() => _formError = paidOnError);
      return;
    }
    setState(() => _busy = true);
    try {
      final res = await widget.api.post(
        '/api/v1/submissions',
        {
          'reference': Validators.normalizeReference(_reference.text),
          'channel': _channel,
          'amountCentavos': Validators.parseAmountToCentavos(_amount.text),
          'paidOn': Validators.isoDate(_paidOn!),
          'purpose': _purpose,
        },
        {'idempotency-key': _idempotencyKey},
      ) as Map<String, dynamic>;
      final created = Submission.fromJson(res);
      if (!mounted) return;
      _formKey.currentState!.reset();
      _reference.clear();
      _amount.clear();
      setState(() {
        _paidOn = null;
        _channel = null;
        _idempotencyKey = newUuidV4(); // next submission gets a new key
      });
      showStatusMessage(context, 'Submitted. Reference ${created.referenceMasked} is now ${created.status == 'EXCEPTION' ? 'under additional review' : 'queued for verification'}.');
      widget.onSubmitted(created);
    } on ApiException catch (e) {
      if (!mounted) return;
      setState(() {
        if (e.kind == ApiErrorKind.validation && e.fields.isNotEmpty) {
          _serverErrors = e.fields;
          _formError = 'Please correct the highlighted fields.';
        } else if (e.code == 'DUPLICATE_REFERENCE') {
          _formError = 'You already submitted this payment reference. Check your submissions list.';
        } else {
          // Network/timeout: keep the same Idempotency-Key so pressing Submit again is safe.
          _formError = e.userMessage;
        }
      });
      _formKey.currentState!.validate();
      if (_serverErrors['paidOn'] != null) setState(() => _formError = _serverErrors['paidOn']);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    return Form(
      key: _formKey,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text('Submit a payment reference', style: Theme.of(context).textTheme.titleMedium),
          const SizedBox(height: 4),
          const Text('Do not enter account numbers, names or receipt photos. Only the reference is needed.'),
          const SizedBox(height: 12),
          if (_formError != null)
            Semantics(
              liveRegion: true,
              child: Container(
                key: const Key('formError'),
                padding: const EdgeInsets.all(10),
                margin: const EdgeInsets.only(bottom: 12),
                decoration: BoxDecoration(color: scheme.errorContainer, borderRadius: BorderRadius.circular(8)),
                child: Text(_formError!, style: TextStyle(color: scheme.onErrorContainer)),
              ),
            ),
          TextFormField(
            key: const Key('referenceField'),
            controller: _reference,
            decoration: const InputDecoration(
              labelText: 'Payment reference number',
              helperText: '8–30 letters, digits or hyphens',
              border: OutlineInputBorder(),
            ),
            textCapitalization: TextCapitalization.characters,
            onChanged: (_) => _clearServerError('reference'),
            validator: (v) => _withServer('reference', Validators.reference(v)),
          ),
          const SizedBox(height: 12),
          DropdownButtonFormField<String>(
            key: const Key('channelField'),
            value: _channel,
            decoration: const InputDecoration(labelText: 'Payment channel', border: OutlineInputBorder()),
            items: [for (final e in channelLabels.entries) DropdownMenuItem(value: e.key, child: Text(e.value))],
            onChanged: (v) {
              setState(() => _channel = v);
              _clearServerError('channel');
            },
            validator: (v) => _withServer('channel', v == null ? 'Choose a payment channel' : null),
          ),
          const SizedBox(height: 12),
          TextFormField(
            key: const Key('amountField'),
            controller: _amount,
            decoration: const InputDecoration(labelText: 'Amount paid (PHP)', prefixText: '₱ ', border: OutlineInputBorder()),
            keyboardType: const TextInputType.numberWithOptions(decimal: true),
            onChanged: (_) => _clearServerError('amountCentavos'),
            validator: (v) => _withServer('amountCentavos', Validators.amount(v)),
          ),
          const SizedBox(height: 12),
          OutlinedButton.icon(
            key: const Key('dateField'),
            onPressed: _pickDate,
            icon: const Icon(Icons.event),
            label: Text(_paidOn == null ? 'Choose payment date' : 'Paid on ${Validators.isoDate(_paidOn!)}'),
          ),
          const SizedBox(height: 12),
          DropdownButtonFormField<String>(
            value: _purpose,
            decoration: const InputDecoration(labelText: 'Purpose', border: OutlineInputBorder()),
            items: [for (final e in purposeLabels.entries) DropdownMenuItem(value: e.key, child: Text(e.value))],
            onChanged: (v) => setState(() => _purpose = v ?? 'TUITION'),
          ),
          const SizedBox(height: 16),
          FilledButton(
            key: const Key('submitButton'),
            onPressed: _busy ? null : _submit,
            child: _busy
                ? const SizedBox(height: 20, width: 20, child: CircularProgressIndicator(strokeWidth: 2))
                : const Text('Submit for verification'),
          ),
        ],
      ),
    );
  }
}
