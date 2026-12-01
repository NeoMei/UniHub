# frozen_string_literal: true

require "clockwork"

# Keep Lago's own intervals, retry behavior and cleanup for the retained services.
module UnihubInvoiceSchedule
  JOBS = %w[
    refresh_draft_invoices finalize_invoices mark_invoices_as_payment_overdue retry_failed_invoices
    retry_pending_vies_checks api_keys_track_usage clean_webhooks clean_inbound_webhooks
    clean_record_deletions retry_inbound_webhooks
  ].freeze

  def every(period, job, options = {}, &block)
    super if JOBS.include?(job.delete_prefix("schedule:"))
  end
end

Clockwork.manager.singleton_class.prepend(UnihubInvoiceSchedule)
require_relative "clock"
