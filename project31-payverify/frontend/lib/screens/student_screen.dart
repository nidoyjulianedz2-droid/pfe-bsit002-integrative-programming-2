import 'package:flutter/material.dart';

import '../core/api_client.dart';
import '../core/models.dart';
import '../widgets/common.dart';
import 'submit_form.dart';

class StudentScreen extends StatefulWidget {
  const StudentScreen({super.key, required this.api});

  final ApiClient api;

  @override
  State<StudentScreen> createState() => _StudentScreenState();
}

class _StudentScreenState extends State<StudentScreen> {
  List<Submission> _items = [];
  bool _loading = true;
  ApiException? _error;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      final res = await widget.api.get('/api/v1/submissions') as Map<String, dynamic>;
      _items = (res['items'] as List).map((e) => Submission.fromJson(e as Map<String, dynamic>)).toList();
    } on ApiException catch (e) {
      _error = e;
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  Future<void> _acknowledge(Submission s) async {
    try {
      await widget.api.post('/api/v1/submissions/${s.id}/acknowledge', {'version': s.version});
      if (mounted) showStatusMessage(context, 'Thank you. Outcome acknowledged.');
    } on ApiException catch (e) {
      if (mounted) showStatusMessage(context, e.kind == ApiErrorKind.conflict ? 'This item changed. The list has been refreshed.' : e.userMessage, error: true);
    }
    await _load();
  }

  @override
  Widget build(BuildContext context) {
    final form = Card(
      child: Padding(
        padding: const EdgeInsets.all(16),
        child: SubmitForm(api: widget.api, onSubmitted: (_) => _load()),
      ),
    );
    final list = _SubmissionList(
      items: _items,
      loading: _loading,
      error: _error,
      onRetry: _load,
      onAcknowledge: _acknowledge,
    );
    return LayoutBuilder(builder: (context, c) {
      if (c.maxWidth >= Breakpoints.wide) {
        return Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
          SizedBox(width: 420, child: SingleChildScrollView(padding: const EdgeInsets.all(16), child: form)),
          const VerticalDivider(width: 1),
          Expanded(child: list),
        ]);
      }
      return RefreshIndicator(
        onRefresh: _load,
        child: ListView(padding: const EdgeInsets.all(12), children: [
          form,
          const SizedBox(height: 12),
          SizedBox(height: 520, child: list),
        ]),
      );
    });
  }
}

class _SubmissionList extends StatelessWidget {
  const _SubmissionList({
    required this.items,
    required this.loading,
    required this.error,
    required this.onRetry,
    required this.onAcknowledge,
  });

  final List<Submission> items;
  final bool loading;
  final ApiException? error;
  final Future<void> Function() onRetry;
  final Future<void> Function(Submission) onAcknowledge;

  String _statusHelp(Submission s) => switch (s.status) {
        'QUEUED' => 'Waiting for a verifier to be assigned.',
        'PENDING_REVIEW' => 'A cashier is checking this payment.',
        'EXCEPTION' => 'Needs additional review by service staff. No action needed from you yet.',
        'VERIFIED' => 'Payment verified. Please acknowledge.',
        'REJECTED' => 'Not verified${s.reasonCode != null ? ' (${rejectionReasons[s.reasonCode] ?? s.reasonCode})' : ''}. You may submit a corrected reference.',
        'ACKNOWLEDGED' => 'Acknowledged. Staff will close this record.',
        'CLOSED' => 'Closed.',
        _ => '',
      };

  @override
  Widget build(BuildContext context) {
    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      Padding(
        padding: const EdgeInsets.fromLTRB(16, 16, 8, 8),
        child: Row(children: [
          Expanded(child: Text('My submissions', style: Theme.of(context).textTheme.titleMedium)),
          IconButton(tooltip: 'Refresh', onPressed: onRetry, icon: const Icon(Icons.refresh)),
        ]),
      ),
      Expanded(
        child: AsyncBody(
          loading: loading,
          error: error,
          isEmpty: items.isEmpty,
          emptyMessage: 'No submissions yet. Submit your first payment reference.',
          onRetry: onRetry,
          child: ListView.separated(
            padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 4),
            itemCount: items.length,
            separatorBuilder: (_, __) => const SizedBox(height: 8),
            itemBuilder: (context, i) {
              final s = items[i];
              return Card(
                child: Padding(
                  padding: const EdgeInsets.all(12),
                  child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                    Wrap(spacing: 12, runSpacing: 6, crossAxisAlignment: WrapCrossAlignment.center, children: [
                      Text(s.referenceMasked, style: const TextStyle(fontWeight: FontWeight.w600, fontFamily: 'monospace')),
                      StatusChip(s.status),
                    ]),
                    const SizedBox(height: 6),
                    Text('${formatPhp(s.amountCentavos)} · ${channelLabels[s.channel] ?? s.channel} · paid ${s.paidOn}'),
                    const SizedBox(height: 4),
                    Text(_statusHelp(s), style: Theme.of(context).textTheme.bodySmall),
                    if (s.canAcknowledge)
                      Align(
                        alignment: Alignment.centerRight,
                        child: TextButton.icon(
                          onPressed: () => onAcknowledge(s),
                          icon: const Icon(Icons.check),
                          label: const Text('Acknowledge'),
                        ),
                      ),
                  ]),
                ),
              );
            },
          ),
        ),
      ),
    ]);
  }
}
