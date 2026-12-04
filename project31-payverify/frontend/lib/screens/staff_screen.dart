import 'package:flutter/material.dart';

import '../core/api_client.dart';
import '../core/models.dart';
import '../widgets/common.dart';

/// Service staff: exceptions, open alerts, failed notifications (dead letters), and closure.
class StaffScreen extends StatelessWidget {
  const StaffScreen({super.key, required this.api});

  final ApiClient api;

  @override
  Widget build(BuildContext context) {
    return DefaultTabController(
      length: 4,
      child: Column(children: [
        const TabBar(isScrollable: true, tabs: [
          Tab(icon: Icon(Icons.flag_outlined), text: 'Exceptions'),
          Tab(icon: Icon(Icons.notifications_active_outlined), text: 'Alerts'),
          Tab(icon: Icon(Icons.mark_email_unread_outlined), text: 'Failed notifications'),
          Tab(icon: Icon(Icons.task_alt), text: 'Ready to close'),
        ]),
        Expanded(
          child: TabBarView(children: [
            _SubmissionTab(api: api, status: 'EXCEPTION'),
            _AlertsTab(api: api),
            _DeadLetterTab(api: api),
            _SubmissionTab(api: api, status: 'ACKNOWLEDGED'),
          ]),
        ),
      ]),
    );
  }
}

/// Shared load/error/empty handling for staff tabs.
abstract class _LoadingState<W extends StatefulWidget, T> extends State<W> {
  List<T> items = [];
  bool loading = true;
  ApiException? error;

  Future<List<T>> fetch();

  @override
  void initState() {
    super.initState();
    load();
  }

  Future<void> load() async {
    setState(() {
      loading = true;
      error = null;
    });
    try {
      items = await fetch();
    } on ApiException catch (e) {
      error = e;
    } finally {
      if (mounted) setState(() => loading = false);
    }
  }

  Future<void> act(Future<void> Function() action, String successMessage) async {
    try {
      await action();
      if (mounted) showStatusMessage(context, successMessage);
    } on ApiException catch (e) {
      if (mounted) showStatusMessage(context, e.kind == ApiErrorKind.conflict ? 'This item changed. The list was refreshed.' : e.userMessage, error: true);
    }
    await load();
  }

  Widget body(String emptyMessage, Widget Function(T) row) => AsyncBody(
        loading: loading,
        error: error,
        isEmpty: items.isEmpty,
        emptyMessage: emptyMessage,
        onRetry: load,
        child: RefreshIndicator(
          onRefresh: load,
          child: ListView.separated(
            padding: const EdgeInsets.all(12),
            itemCount: items.length,
            separatorBuilder: (_, __) => const SizedBox(height: 8),
            itemBuilder: (_, i) => row(items[i]),
          ),
        ),
      );
}

class _SubmissionTab extends StatefulWidget {
  const _SubmissionTab({required this.api, required this.status});

  final ApiClient api;
  final String status;

  @override
  State<_SubmissionTab> createState() => _SubmissionTabState();
}

class _SubmissionTabState extends _LoadingState<_SubmissionTab, Submission> {
  @override
  Future<List<Submission>> fetch() async {
    final res = await widget.api.get('/api/v1/staff/submissions?status=${widget.status}') as Map<String, dynamic>;
    return (res['items'] as List).map((e) => Submission.fromJson(e as Map<String, dynamic>)).toList();
  }

  @override
  Widget build(BuildContext context) {
    final isExceptions = widget.status == 'EXCEPTION';
    return body(isExceptions ? 'No open exceptions.' : 'Nothing waiting to be closed.', (s) {
      return Card(
        child: Padding(
          padding: const EdgeInsets.all(12),
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Wrap(spacing: 12, crossAxisAlignment: WrapCrossAlignment.center, children: [
              Text(s.referenceMasked, style: const TextStyle(fontWeight: FontWeight.w600, fontFamily: 'monospace')),
              StatusChip(s.status),
              if (s.reasonCode != null) Text(exceptionReasons[s.reasonCode] ?? rejectionReasons[s.reasonCode] ?? s.reasonCode!),
            ]),
            const SizedBox(height: 4),
            Text('${formatPhp(s.amountCentavos)} · ${channelLabels[s.channel] ?? s.channel} · paid ${s.paidOn}'),
            if (s.duplicateOf != null) Text('Matches an earlier active submission (${s.duplicateOf!.substring(0, 8)}…)', style: Theme.of(context).textTheme.bodySmall),
            const SizedBox(height: 8),
            Wrap(spacing: 8, children: isExceptions
                ? [
                    FilledButton.tonal(
                      onPressed: () => act(() => widget.api.post('/api/v1/staff/submissions/${s.id}/resolve', {'action': 'REQUEUE', 'version': s.version}), 'Returned to the verification queue.'),
                      child: const Text('Return to queue'),
                    ),
                    OutlinedButton(
                      onPressed: () async {
                        final reason = await pickReason(context, 'Reason for rejection', rejectionReasons);
                        if (reason == null) return;
                        await act(() => widget.api.post('/api/v1/staff/submissions/${s.id}/resolve', {'action': 'REJECT', 'reasonCode': reason, 'version': s.version}), 'Rejected. The student will be notified.');
                      },
                      child: const Text('Reject'),
                    ),
                  ]
                : [
                    FilledButton.tonal(
                      onPressed: () => act(() => widget.api.post('/api/v1/staff/submissions/${s.id}/close', {'version': s.version}), 'Record closed.'),
                      child: const Text('Close record'),
                    ),
                  ]),
          ]),
        ),
      );
    });
  }
}

class _AlertsTab extends StatefulWidget {
  const _AlertsTab({required this.api});

  final ApiClient api;

  @override
  State<_AlertsTab> createState() => _AlertsTabState();
}

class _AlertsTabState extends _LoadingState<_AlertsTab, AlertItem> {
  static const _labels = {
    'PENDING_REVIEW_OVERDUE': 'Review overdue',
    'DUPLICATE_REFERENCE': 'Duplicate reference',
    'EXCEPTION_RAISED': 'Exception raised',
    'NOTIFICATION_DEAD_LETTER': 'Notification failed',
  };

  @override
  Future<List<AlertItem>> fetch() async {
    final res = await widget.api.get('/api/v1/alerts') as Map<String, dynamic>;
    return (res['items'] as List).map((e) => AlertItem.fromJson(e as Map<String, dynamic>)).toList();
  }

  @override
  Widget build(BuildContext context) {
    return body('No open alerts.', (a) => Card(
          child: ListTile(
            leading: Icon(a.severity == 'HIGH' ? Icons.priority_high : Icons.schedule),
            title: Text(_labels[a.type] ?? a.type),
            subtitle: Text('${a.severity} · ${a.createdAt.substring(0, 16).replaceFirst('T', ' ')} UTC'),
            trailing: TextButton(
              onPressed: () => act(() => widget.api.post('/api/v1/alerts/${a.id}/acknowledge'), 'Alert acknowledged.'),
              child: const Text('Acknowledge'),
            ),
          ),
        ));
  }
}

class _DeadLetterTab extends StatefulWidget {
  const _DeadLetterTab({required this.api});

  final ApiClient api;

  @override
  State<_DeadLetterTab> createState() => _DeadLetterTabState();
}

class _DeadLetterTabState extends _LoadingState<_DeadLetterTab, DeadLetter> {
  @override
  Future<List<DeadLetter>> fetch() async {
    final res = await widget.api.get('/api/v1/notifications/dead-letters') as Map<String, dynamic>;
    return (res['items'] as List).map((e) => DeadLetter.fromJson(e as Map<String, dynamic>)).toList();
  }

  @override
  Widget build(BuildContext context) {
    return body('No failed notifications.', (d) => Card(
          child: Padding(
            padding: const EdgeInsets.all(12),
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text('Status "${d.notifiedStatus}" for ${d.referenceMasked} was not delivered', style: const TextStyle(fontWeight: FontWeight.w600)),
              Text('Attempts: ${d.attempts} · Last error: ${d.lastError ?? '-'}'),
              const SizedBox(height: 8),
              Wrap(spacing: 8, children: [
                FilledButton.tonal(
                  onPressed: () => act(() => widget.api.post('/api/v1/notifications/dead-letters/${d.id}/retry'), 'Notification queued for another attempt.'),
                  child: const Text('Retry now'),
                ),
                OutlinedButton(
                  onPressed: () => act(() => widget.api.post('/api/v1/notifications/dead-letters/${d.id}/resolve'), 'Marked as handled manually.'),
                  child: const Text('Handled manually'),
                ),
              ]),
            ]),
          ),
        ));
  }
}
