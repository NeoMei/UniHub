# Run via rails runner on a disposable database with the invoice-only initializer mounted.
raise "Use the isolated invoice fixture" unless ENV["UNIHUB_INVOICE_FIXTURE"] == "1" && URI(ENV.fetch("DATABASE_URL")).host == "db" && Organization.none?
org = Organizations::CreateService.call!(name: "Invoice fixture", document_numbering: "per_organization").organization
api = ActionDispatch::Integration::Session.new(Rails.application)
headers = {"Authorization" => "Bearer #{org.api_keys.first.value}"}
request = lambda do |method, path, payload = nil|
  api.public_send(method, path, params: payload, headers: headers, as: :json)
  JSON.parse(api.response.body)
end
success = lambda do |field|
  raise "#{field}: #{api.response.status}" unless api.response.successful?
end
request.call(:post, "/api/v1/customers", {customer: {external_id: "fixture", name: "Fixture", currency: "CNY"}})
success.call("customer")
request.call(:post, "/api/v1/add_ons", {add_on: {code: "fixture", name: "Fixture", amount_cents: 123, amount_currency: "CNY"}})
success.call("add-on")
invoice = request.call(:post, "/api/v1/invoices", {invoice: {external_customer_id: "fixture", currency: "CNY", skip_psp: true,
  fees: [{add_on_code: "fixture", units: 1, unit_amount_cents: 123}]}})
success.call("invoice")
path = "/api/v1/invoices/#{invoice.fetch("invoice").fetch("lago_id")}"
request.call(:put, path, {invoice: {payment_status: "succeeded"}})
success.call("mark paid")
readback = request.call(:get, path).fetch("invoice")
raise "incorrect receipt" unless readback.values_at("payment_status", "total_amount_cents") == ["succeeded", 123]

%w[plans billable_metrics subscriptions wallets coupons events payments].each do |feature|
  response = request.call(:post, "/api/v1/#{feature}", {})
  raise "unexpected #{feature} response" unless api.response.status == 403 && response["code"] == "invoice_only"
end

password = SecureRandom.hex(24)
user = User.create!(email: "invoice-clerk@example.invalid", password: password)
member = Membership.create!(organization: org, user: user)
role = Role.find_or_create_by!(code: "admin", organization_id: nil) { |r| r.name = "Admin"; r.admin = true }
MembershipRole.create!(membership: member, role: role, organization_id: org.id)
permissions = member.permissions_hash
raise "invoice permissions missing" unless %w[invoices:view customers:view addons:create organization:update].all? { |p| permissions[p] }
raise "inactive modules visible" if %w[plans:view subscriptions:view billable_metrics:view payments:create wallets:create].any? { |p| permissions[p] }
native = UsersService.call(:login, user.email, password)
raise "fixture login failed" unless native.success?
gql = lambda do |query|
  api.post("/graphql", params: {query: query}, headers: {"Authorization" => "Bearer #{native.token}", "X-Lago-Organization" => org.id}, as: :json)
  JSON.parse(api.response.body)
end
raise "native invoice list" unless gql.call("{invoices(limit: 1) {collection {id}}}").dig("data", "invoices", "collection")&.size == 1
raise "native plan list still available" unless gql.call("{plans(limit: 1) {collection {id}}}").dig("errors", 0, "extensions", "code") == "forbidden"
puts "PASS customer, add-on, one-off invoice, mark paid, readback, inactive REST writes and native permissions"
