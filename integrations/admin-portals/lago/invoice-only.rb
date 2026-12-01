# frozen_string_literal: true

# Optional Rails initializer for a UniHub instance that issues one-off invoices.
module UnihubInvoiceOnly
  MEMBERSHIP_MODULES = %w[
    addons audit_logs authentication_methods billing_entities credit_notes customers developers
    invoice_custom_sections invoices organization roles security_logs
  ].freeze
  REST_RESOURCES = %w[
    activity_log add_on api_log billing_entity credit_note customer fee invoice invoice_custom_section
    organization security_log tax webhook_endpoint webhook_jwt_public_key
  ].freeze
  BILLING_MUTATIONS = %w[
    AddOns AdjustedFees Admin ApiKeys Auth BillingEntities CreditNotes Customers DataExports Invites
    InvoiceCustomSections Invoices LoginUser Memberships Organizations PasswordResets RegisterUser
    Roles Taxes WebhookEndpoints Webhooks
  ].freeze
  NON_INVOICE_ACTIONS = %w[
    BillingEntities::UpdateAppliedDunningCampaign Invoices::GeneratePaymentUrl Invoices::LoseDispute
    Invoices::RetryAllPayments Invoices::RetryPayment
  ].freeze

  module MembershipPermissions
    def permissions_hash
      super.to_h do |permission, granted|
        feature = permission.split(":", 2).first
        enabled = MEMBERSHIP_MODULES.include?(feature) && !permission.start_with?("organization:integrations:")
        [permission, granted && enabled]
      end
    end
  end

  module RestAccess
    private

    def authorize
      disabled_action = %w[checkout_url x402_payment_url payment_url retry_payment lose_dispute].include?(action_name)
      return forbidden_error(code: "invoice_only") if disabled_action || !REST_RESOURCES.include?(resource_name)

      super
    end
  end

  module MutationAccess
    private

    def ready?(**args)
      operation = self.class.name.delete_prefix("Mutations::")
      enabled = BILLING_MUTATIONS.include?(operation.split("::", 2).first) ||
        %w[CustomerPortal::DownloadInvoice CustomerPortal::GenerateUrl].include?(operation)
      unless enabled && !NON_INVOICE_ACTIONS.include?(operation)
        raise GraphQL::ExecutionError.new("Invoice-only deployment", extensions: {status: :forbidden, code: "invoice_only"})
      end

      super
    end
  end
end

Rails.application.config.to_prepare do
  Membership.prepend(UnihubInvoiceOnly::MembershipPermissions)
  Api::BaseController.prepend(UnihubInvoiceOnly::RestAccess)
  Mutations::BaseMutation.prepend(UnihubInvoiceOnly::MutationAccess)
end
