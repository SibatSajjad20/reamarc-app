import React, { useEffect, useMemo, useState } from 'react';
import {
  Check,
  Copy,
  ExternalLink,
  FileText,
  Link2,
  MessageCircle,
  Share2,
  Zap,
} from 'lucide-react';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { useToast } from '@/context/ToastContext';
import { taskService } from '@/services/taskService';
import type { Task, TaskAttachment } from '@/types/task';
import {
  buildTaskShareText,
  buildTaskShareUrl,
  buildWhatsAppSendUrl,
  type TaskShareFormatMode,
} from '@/utils/taskShareFormat';

interface Props {
  task: Task | null;
  attachments?: TaskAttachment[];
  isOpen: boolean;
  onClose: () => void;
}

export const TaskShareModal: React.FC<Props> = ({
  task,
  attachments: providedAttachments,
  isOpen,
  onClose,
}) => {
  const { addToast } = useToast();
  const [formatMode, setFormatMode] = useState<TaskShareFormatMode>('whatsapp');
  const [copiedText, setCopiedText] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);
  const [hydratedTask, setHydratedTask] = useState<Task | null>(null);
  const [hydratedAttachments, setHydratedAttachments] = useState<TaskAttachment[] | undefined>(
    undefined,
  );

  // Reset transient feedback & hydrate full task details when opened from a lightweight list row.
  useEffect(() => {
    if (!isOpen || !task?.id) {
      setHydratedTask(null);
      setHydratedAttachments(undefined);
      return;
    }
    setCopiedText(false);
    setCopiedLink(false);

    const taskId = task.id;
    const needsTaskFetch =
      (Boolean(task.subtasks_count) && !(task.subtasks && task.subtasks.length)) ||
      task.description === undefined;
    const needsAttachmentsFetch =
      providedAttachments === undefined && (task.attachments_count || 0) > 0;

    if (!needsTaskFetch && !needsAttachmentsFetch) {
      setHydratedTask(null);
      setHydratedAttachments(undefined);
      return;
    }

    let cancelled = false;
    void (async () => {
      const [fullRes, attRes] = await Promise.all([
        needsTaskFetch
          ? Promise.resolve(taskService.getTask(taskId)).catch(() => null)
          : Promise.resolve(null),
        needsAttachmentsFetch
          ? Promise.resolve(taskService.getAttachments(taskId)).catch(() => ({
              items: [] as TaskAttachment[],
            }))
          : Promise.resolve(null),
      ]);
      if (cancelled) return;
      if (fullRes) setHydratedTask(fullRes);
      if (attRes) setHydratedAttachments(attRes.items || []);
    })();

    return () => {
      cancelled = true;
    };
  }, [
    isOpen,
    task?.id,
    task?.subtasks_count,
    task?.subtasks,
    task?.description,
    task?.attachments_count,
    providedAttachments,
  ]);

  const displayTask = useMemo(() => {
    if (!task) return null;
    if (!hydratedTask || hydratedTask.id !== task.id) return task;
    return { ...task, ...hydratedTask };
  }, [task, hydratedTask]);

  const effectiveAttachments = providedAttachments ?? hydratedAttachments;

  const taskUrl = useMemo(
    () => (displayTask ? buildTaskShareUrl(displayTask.id) : ''),
    [displayTask],
  );

  const activeContent = useMemo(() => {
    if (!displayTask) return '';
    return buildTaskShareText(formatMode, displayTask, {
      attachments: effectiveAttachments,
    });
  }, [formatMode, displayTask, effectiveAttachments]);

  if (!isOpen || !displayTask) return null;

  const copyToClipboard = async (value: string, onSuccess: () => void, label: string) => {
    try {
      await navigator.clipboard.writeText(value);
      onSuccess();
    } catch {
      addToast('Copy failed', `Could not copy ${label} to clipboard.`, 'error');
    }
  };

  const handleCopyLink = async () => {
    await copyToClipboard(
      taskUrl,
      () => {
        setCopiedLink(true);
        window.setTimeout(() => setCopiedLink(false), 2000);
      },
      'task link',
    );
  };

  const handleCopyText = async () => {
    await copyToClipboard(
      activeContent,
      () => {
        setCopiedText(true);
        window.setTimeout(() => setCopiedText(false), 2000);
      },
      'task summary',
    );
  };

  const handleWhatsAppShare = () => {
    const { url, truncated } = buildWhatsAppSendUrl(activeContent, taskUrl);
    if (truncated) {
      addToast(
        'Shortened for WhatsApp',
        'Long description was trimmed to fit WhatsApp. Use "Copy all text" for the full brief.',
        'info',
      );
    }
    window.open(url, '_blank', 'noopener,noreferrer');
  };

  const handleNativeShare = async () => {
    if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
      try {
        await navigator.share({
          title: `[${displayTask.serial || 'TASK'}] ${displayTask.title}`,
          text: activeContent,
          url: taskUrl,
        });
        return;
      } catch {
        // User cancelled or native share failed; fall through only when unsupported.
        return;
      }
    }
    await handleCopyText();
  };

  const showWhatsAppButton = formatMode === 'whatsapp' || formatMode === 'quick';

  return (
    <Dialog
      open={isOpen}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        maxWidth="md"
        className="p-0 overflow-hidden flex flex-col max-h-[90vh]"
        data-testid="task-share-modal"
      >
        {/* Header */}
        <div className="px-6 py-4 border-b border-border flex items-center justify-between bg-surface">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="p-2 rounded-md bg-accent-soft text-accent shrink-0">
              <Share2 className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                {displayTask.serial && (
                  <span className="font-numeric font-medium text-caption px-2 py-0.5 rounded bg-subtle text-fg border border-border shrink-0">
                    {displayTask.serial}
                  </span>
                )}
                <DialogTitle className="text-ui font-semibold text-fg truncate max-w-xs">
                  Share task
                </DialogTitle>
              </div>
              <DialogDescription className="text-caption text-fg-muted mt-0.5 truncate">
                {displayTask.title}
              </DialogDescription>
            </div>
          </div>
        </div>

        {/* Direct Team Task Link Bar */}
        <div className="mx-6 mt-4 p-3 rounded-md bg-subtle border border-border flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0 flex-1">
            <div className="p-1.5 rounded-md bg-accent-soft text-accent shrink-0">
              <Link2 className="w-3.5 h-3.5" />
            </div>
            <div className="min-w-0 flex-1">
              <span className="text-caption font-medium text-fg block truncate">
                Team task link
              </span>
              <span
                className="text-caption text-fg-muted block truncate font-mono"
                data-testid="task-share-url"
              >
                {taskUrl}
              </span>
              <span className="text-micro text-fg-muted block mt-0.5">
                Visible to team members with access to this task
              </span>
            </div>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => void handleCopyLink()}
              data-testid="task-share-copy-link"
            >
              {copiedLink ? (
                <Check className="w-3.5 h-3.5" />
              ) : (
                <Copy className="w-3.5 h-3.5" />
              )}
              <span>{copiedLink ? 'Copied' : 'Copy link'}</span>
            </Button>
            <a
              href={taskUrl}
              target="_blank"
              rel="noreferrer"
              className="p-1.5 rounded-md border border-border hover:bg-hover text-fg-muted transition inline-flex items-center justify-center"
              title="Open task in new tab"
              aria-label="Open task in new tab"
            >
              <ExternalLink className="w-3.5 h-3.5" />
            </a>
          </div>
        </div>

        {/* Format Selector Tabs */}
        <div className="px-6 pt-4 pb-2 border-b border-border bg-subtle flex items-center justify-between gap-2 mt-4">
          <div className="flex items-center gap-1 p-0.5 rounded-md bg-surface border border-border text-xs">
            <button
              type="button"
              onClick={() => setFormatMode('whatsapp')}
              data-testid="task-share-tab-whatsapp"
              className={`px-3 py-1.5 rounded-sm font-medium transition cursor-pointer flex items-center gap-1.5 ${
                formatMode === 'whatsapp'
                  ? 'bg-subtle text-fg font-semibold shadow-xs'
                  : 'text-fg-muted hover:text-fg'
              }`}
            >
              <MessageCircle className="w-3.5 h-3.5" />
              <span>WhatsApp</span>
            </button>
            <button
              type="button"
              onClick={() => setFormatMode('quick')}
              data-testid="task-share-tab-quick"
              className={`px-3 py-1.5 rounded-sm font-medium transition cursor-pointer flex items-center gap-1.5 ${
                formatMode === 'quick'
                  ? 'bg-subtle text-fg font-semibold shadow-xs'
                  : 'text-fg-muted hover:text-fg'
              }`}
            >
              <Zap className="w-3.5 h-3.5" />
              <span>Quick ping</span>
            </button>
            <button
              type="button"
              onClick={() => setFormatMode('full')}
              data-testid="task-share-tab-full"
              className={`px-3 py-1.5 rounded-sm font-medium transition cursor-pointer flex items-center gap-1.5 ${
                formatMode === 'full'
                  ? 'bg-subtle text-fg font-semibold shadow-xs'
                  : 'text-fg-muted hover:text-fg'
              }`}
            >
              <FileText className="w-3.5 h-3.5" />
              <span>Full brief</span>
            </button>
          </div>
        </div>

        {/* Content Preview Box */}
        <div className="flex-1 p-6 overflow-y-auto min-h-[200px] max-h-[360px]">
          <pre
            data-testid="task-share-preview"
            className="text-small font-sans leading-relaxed whitespace-pre-wrap break-words text-fg bg-subtle p-4 rounded-md border border-border"
          >
            {activeContent}
          </pre>
        </div>

        {/* Action Buttons Footer */}
        <div className="px-6 py-4 border-t border-border flex items-center justify-between bg-surface gap-3 flex-wrap">
          <div className="flex items-center gap-2">
            {showWhatsAppButton && (
              <Button
                type="button"
                variant="secondary"
                onClick={handleWhatsAppShare}
                data-testid="task-share-open-whatsapp"
              >
                <MessageCircle className="w-3.5 h-3.5 mr-1.5" />
                <span>Open in WhatsApp</span>
              </Button>
            )}
            <Button
              type="button"
              variant="secondary"
              onClick={() => void handleNativeShare()}
              data-testid="task-share-native"
            >
              <Share2 className="w-3.5 h-3.5 mr-1.5" />
              <span>Share…</span>
            </Button>
          </div>

          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="primary"
              onClick={() => void handleCopyText()}
              data-testid="task-share-copy-text"
            >
              {copiedText ? (
                <Check className="w-3.5 h-3.5 mr-1.5" />
              ) : (
                <Copy className="w-3.5 h-3.5 mr-1.5" />
              )}
              <span>{copiedText ? 'Copied' : 'Copy all text'}</span>
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
};
