import 'package:flutter/material.dart';

import '../core/api_client.dart';
import '../core/models.dart';
import '../widgets/common.dart';

/// Cashier / verifier: own assigned queue + review detail with Verify / Reject / Exception.
class VerifierScreen extends StatefulWidget {
  const VerifierScreen({super.key, required this.api});

  final ApiClient api;

  @override
  State<VerifierScreen> createState() => _VerifierScreenState();
}

class _VerifierScreenState extends State<VerifierScreen> {
  List<Submission> _items = [];
  bool _loading = true;
  ApiException? _error;
  String? _selectedId;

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
      final res = await widget.api.get('/api/v1/queue') as Map<String, dynamic>;
      _items = (res['items'] as List).map((e) => Submission.fromJson(e as Map<String, dynamic>)).toList();
      if (_selectedId != null && !_items.any((s) => s.id == _selectedId)) _selectedId = null;
    } on ApiException catch (e) {
      _error = e;
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  void _onDecided() {
    setState(() => _selectedId = null);
    _load();
  }

  @override
  Widget build(BuildContext context) {
    return LayoutBuilder(builder: (context, c) {
      final wide = c.maxWidth >= Breakpoints.wide;
      final list = Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(16, 16, 8, 8),
          child: Row(children: [
            Expanded(child: Text('My review queue (${_items.length})', style: Theme.of(context).textTheme.titleMedium)),
            IconButton(tooltip: 'Refresh', onPressed: _load, icon: const Icon(Icons.refresh)),
          ]),
        ),
        Expanded(
          child: AsyncBody(
            loading: _loading,
            error: _error,
            isEmpty: _items.isEmpty,
            emptyMessage: 'No items assigned to you right now.',
            onRetry: _load,
            child: ListView.builder(
              itemCount: _items.length,
              itemBuilder: (context, i) {
                final s = _items[i];
                return ListTile(
                  selected: s.id == _selectedId,
                  title: Text('${s.referenceMasked} · ${formatPhp(s.amountCentavos)}'),
                  subtitle: Text('${channelLabels[s.channel] ?? s.channel} · paid ${s.paidOn}'),
                  trailing: const Icon(Icons.chevron_right),
                  onTap: () {
                    if (wide) {
                      setState(() => _selectedId = s.id);
                    } else {
                      Navigator.of(context).push(MaterialPageRoute(
                        builder: (_) => Scaffold(
                          appBar: AppBar(title: const Text('Review payment')),
                          body: ReviewPanel(api: widget.api, id: s.id, onDecided: () {
                            Navigator.of(context).pop();
                            _onDecided();
                          }),
                        ),
                      ));
                    }
                  },
                );
              },
            ),
          ),
        ),
      ]);
      if (!wide) return list;
      return Row(children: [
        SizedBox(width: 380, child: list),
        const VerticalDivider(width: 1),
        Expanded(
          child: _selectedId == null
              ? const Center(child: Text('Select an item to review.'))
              : ReviewPanel(key: ValueKey(_selectedId), api: widget.api, id: _selectedId!, onDecided: _onDecided),
        ),
      ]);
    });
  }
}

class ReviewPanel extends StatefulWidget {
  const ReviewPanel({super.key, required this.api, required this.id, required this.onDecided});

  final ApiClient api;
  final String id;
  final VoidCallback onDecided;

  @override
  State<ReviewPanel> createState() => _ReviewPanelState();
}

class _ReviewPanelState extends State<ReviewPanel> {
  Submission? _item;
  bool _loading = true;
  bool _busy = false;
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
      _item = Submission.fromJson(await widget.api.get('/api/v1/queue/${widget.id}') as Map<String, dynamic>);
    } on ApiException catch (e) {
      _error = e;
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  Future<void> _decide(String decision) async {
    final s = _item!;
    String? reason;
    if (decision == 'REJECT') {
      reason = await pickReason(context, 'Reason for rejection', rejectionReasons);
      if (reason == null) return;
    } else if (decision == 'EXCEPTION') {
      reason = await pickReason(context, 'Why does this need staff review?', exceptionReasons);
      if (reason == null) return;
    } else {
      if (!mounted) return;
      if (!await confirm(context, 'Verify payment?', 'Confirm that ${s.referenceMasked} matches the payment record for ${formatPhp(s.amountCentavos)}.')) return;
    }
    setState(() => _busy = true);
    try {
      await widget.api.post('/api/v1/queue/${s.id}/decision', {
        'decision': decision,
        if (reason != null) 'reasonCode': reason,
        'version': s.version,
      });
      if (!mounted) return;
      showStatusMessage(context, switch (decision) {
        'VERIFY' => 'Payment verified. The student will be notified.',
        'REJECT' => 'Payment rejected. The student will be notified.',
        _ => 'Sent to service staff as an exception.',
      });
      widget.onDecided();
    } on ApiException catch (e) {
      if (!mounted) return;
      showStatusMessage(context, e.kind == ApiErrorKind.conflict ? 'This item was changed by someone else. Reloaded.' : e.userMessage, error: true);
      if (e.kind == ApiErrorKind.conflict) await _load();
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    return AsyncBody(
      loading: _loading,
      error: _error,
      isEmpty: false,
      emptyMessage: '',
      onRetry: _load,
      child: _item == null
          ? const SizedBox.shrink()
          : SingleChildScrollView(
              padding: const EdgeInsets.all(16),
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Text('Review payment', style: Theme.of(context).textTheme.titleLarge),
                const SizedBox(height: 12),
                _Field('Full reference', SelectableText(_item!.reference ?? '-', style: const TextStyle(fontFamily: 'monospace', fontSize: 18))),
                _Field('Amount', Text(formatPhp(_item!.amountCentavos))),
                _Field('Channel', Text(channelLabels[_item!.channel] ?? _item!.channel)),
                _Field('Paid on', Text(_item!.paidOn)),
                _Field('Purpose', Text(purposeLabels[_item!.purpose] ?? _item!.purpose)),
                const SizedBox(height: 8),
                Text('Viewing the full reference is recorded in the audit log.', style: Theme.of(context).textTheme.bodySmall),
                const SizedBox(height: 16),
                Wrap(spacing: 12, runSpacing: 12, children: [
                  FilledButton.icon(onPressed: _busy ? null : () => _decide('VERIFY'), icon: const Icon(Icons.verified), label: const Text('Verify')),
                  OutlinedButton.icon(onPressed: _busy ? null : () => _decide('REJECT'), icon: const Icon(Icons.block), label: const Text('Reject')),
                  OutlinedButton.icon(onPressed: _busy ? null : () => _decide('EXCEPTION'), icon: const Icon(Icons.flag_outlined), label: const Text('Raise exception')),
                ]),
              ]),
            ),
    );
  }
}

class _Field extends StatelessWidget {
  const _Field(this.label, this.value);

  final String label;
  final Widget value;

  @override
  Widget build(BuildContext context) => Padding(
        padding: const EdgeInsets.symmetric(vertical: 6),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text(label, style: Theme.of(context).textTheme.labelMedium),
          value,
        ]),
      );
}
