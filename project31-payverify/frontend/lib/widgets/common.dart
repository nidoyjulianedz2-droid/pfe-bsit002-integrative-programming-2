import 'package:flutter/material.dart';

import '../core/api_client.dart';

/// Breakpoints used across screens (logical pixels).
class Breakpoints {
  static const double wide = 900;
  static const double narrow = 600;
}

/// Uniform rendering of loading / error / empty / data states for any async list or detail.
class AsyncBody extends StatelessWidget {
  const AsyncBody({
    super.key,
    required this.loading,
    required this.error,
    required this.isEmpty,
    required this.emptyMessage,
    required this.onRetry,
    required this.child,
  });

  final bool loading;
  final ApiException? error;
  final bool isEmpty;
  final String emptyMessage;
  final VoidCallback onRetry;
  final Widget child;

  @override
  Widget build(BuildContext context) {
    if (loading) {
      return Center(
        child: Padding(
          padding: const EdgeInsets.all(24),
          child: Semantics(
            label: 'Loading',
            liveRegion: true,
            child: const CircularProgressIndicator(),
          ),
        ),
      );
    }
    if (error != null) {
      return ErrorPanel(error: error!, onRetry: onRetry);
    }
    if (isEmpty) {
      return Center(
        child: Padding(
          padding: const EdgeInsets.all(24),
          child: Semantics(
            liveRegion: true,
            child: Column(mainAxisSize: MainAxisSize.min, children: [
              const Icon(Icons.inbox_outlined, size: 40),
              const SizedBox(height: 8),
              Text(emptyMessage, textAlign: TextAlign.center),
            ]),
          ),
        ),
      );
    }
    return child;
  }
}

class ErrorPanel extends StatelessWidget {
  const ErrorPanel({super.key, required this.error, required this.onRetry});

  final ApiException error;
  final VoidCallback onRetry;

  IconData get _icon => switch (error.kind) {
        ApiErrorKind.network || ApiErrorKind.timeout => Icons.wifi_off,
        ApiErrorKind.forbidden => Icons.lock_outline,
        ApiErrorKind.server => Icons.error_outline,
        _ => Icons.warning_amber_outlined,
      };

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    return Center(
      child: Padding(
        padding: const EdgeInsets.all(24),
        child: Semantics(
          liveRegion: true,
          child: Column(mainAxisSize: MainAxisSize.min, children: [
            Icon(_icon, size: 40, color: scheme.error),
            const SizedBox(height: 8),
            Text(error.userMessage, textAlign: TextAlign.center),
            const SizedBox(height: 12),
            if (error.kind != ApiErrorKind.forbidden)
              OutlinedButton.icon(
                onPressed: onRetry,
                icon: const Icon(Icons.refresh),
                label: const Text('Try again'),
              ),
          ]),
        ),
      ),
    );
  }
}

class StatusChip extends StatelessWidget {
  const StatusChip(this.status, {super.key});

  final String status;

  static const _labels = {
    'QUEUED': 'Queued',
    'PENDING_REVIEW': 'Under review',
    'VERIFIED': 'Verified',
    'REJECTED': 'Rejected',
    'EXCEPTION': 'Additional review',
    'ACKNOWLEDGED': 'Acknowledged',
    'CLOSED': 'Closed',
  };

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final (Color bg, Color fg) = switch (status) {
      'VERIFIED' || 'CLOSED' || 'ACKNOWLEDGED' => (scheme.primaryContainer, scheme.onPrimaryContainer),
      'REJECTED' => (scheme.errorContainer, scheme.onErrorContainer),
      'EXCEPTION' => (scheme.tertiaryContainer, scheme.onTertiaryContainer),
      _ => (scheme.surfaceContainerHighest, scheme.onSurface),
    };
    final label = _labels[status] ?? status;
    return Semantics(
      label: 'Status: $label',
      excludeSemantics: true,
      child: Container(
        padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
        decoration: BoxDecoration(color: bg, borderRadius: BorderRadius.circular(12)),
        child: Text(label, style: TextStyle(color: fg, fontWeight: FontWeight.w600, fontSize: 12)),
      ),
    );
  }
}

void showStatusMessage(BuildContext context, String message, {bool error = false}) {
  final scheme = Theme.of(context).colorScheme;
  ScaffoldMessenger.of(context)
    ..hideCurrentSnackBar()
    ..showSnackBar(SnackBar(
      content: Semantics(liveRegion: true, child: Text(message)),
      backgroundColor: error ? scheme.error : null,
    ));
}

/// Asks for a reason code from a fixed list; returns null if cancelled.
Future<String?> pickReason(BuildContext context, String title, Map<String, String> reasons) {
  return showDialog<String>(
    context: context,
    builder: (ctx) => SimpleDialog(
      title: Text(title),
      children: [
        for (final e in reasons.entries)
          SimpleDialogOption(onPressed: () => Navigator.pop(ctx, e.key), child: Text(e.value)),
        SimpleDialogOption(onPressed: () => Navigator.pop(ctx), child: const Text('Cancel')),
      ],
    ),
  );
}

Future<bool> confirm(BuildContext context, String title, String body) async {
  final ok = await showDialog<bool>(
    context: context,
    builder: (ctx) => AlertDialog(
      title: Text(title),
      content: Text(body),
      actions: [
        TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Cancel')),
        FilledButton(onPressed: () => Navigator.pop(ctx, true), child: const Text('Confirm')),
      ],
    ),
  );
  return ok ?? false;
}
