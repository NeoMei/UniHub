# Run with bin/rails runner inside the disposable Lago test environment.
raise "Use an isolated fixture database" unless ENV["UNIHUB_FEDERATION_FIXTURE"] == "1" &&
  URI(ENV.fetch("DATABASE_URL")).host == "db" && ENV["UNIHUB_LAGO_PROXY_KEY_FILE"] == "/fixture-key"

issuer = Auth::UnihubAccessToken::ISSUER
subject = "fixture-operator"
membership = nil
password = SecureRandom.base64(36)
ActiveRecord::Base.transaction do
  org = Organizations::CreateService.call!(name: "Fixture billing", document_numbering: "per_organization").organization
  user = User.create!(email: "operator@example.invalid", password: password)
  membership = Membership.create!(organization: org, user: user)
  role = Role.find_or_create_by!(code: "admin", organization_id: nil) { |r| r.name = "Admin"; r.admin = true }
  MembershipRole.create!(membership: membership, role: role, organization_id: org.id)
  link = UnihubIdentityLink.create!(issuer: issuer, subject: subject, membership: membership)
  native = UsersService.call(:login, user.email, password)
  raise "Native login failed" unless native.success? && native.token.present?

  signing_key = JWT::JWK.new(OpenSSL::PKey::EC.generate("secp384r1"))
  jwks = {keys: [signing_key.export]}
  # This runner and its disposable issuer share only a public verification key.
  Auth::UnihubAccessToken.singleton_class.define_method(:signing_keys) { jwks }
  claims = {iss: issuer, sub: subject, aud: Auth::UnihubAccessToken::AUDIENCE,
    client_id: Auth::UnihubAccessToken::CLIENT, iat: Time.now.to_i, exp: 5.minutes.from_now.to_i}
  jwt = ->(c) { JWT.encode(c, signing_key.signing_key, "ES384", kid: signing_key.kid) }
  access = jwt.call(claims)
  headers = {"Origin" => "https://unihub.quukk.com", "X-UniHub-Operator-Subject" => Base64.urlsafe_encode64(subject, padding: false),
    "X-UniHub-Portal-Key" => File.read("/fixture-key").strip}
  session = ActionDispatch::Integration::Session.new(Rails.application)
  session.host! "unihub.quukk.com"
  session.https!
  request = lambda do |operation, extra, expected, token = access|
    session.post "/unihub/session", params: {operation: operation, access_token: token}, headers: headers.merge(extra), as: :json
    raise "#{operation}: got #{session.response.status}, expected #{expected}" unless session.response.status == expected
  end
  request.call("login", {}, 409)
  request.call("link", {}, 403)
  request.call("link", {"Authorization" => "Bearer #{native.token}", "X-UniHub-Portal-Key" => ""}, 403)
  request.call("link", {"Authorization" => "Bearer #{native.token}"}, 401, jwt.call(claims.merge(aud: "another-service")))
  request.call("link", {"Authorization" => "Bearer #{native.token}", "X-UniHub-Operator-Subject" => "different"}, 403)
  raise "Premature account link" if link.reload.verified_at
  request.call("link", {"Authorization" => "Bearer #{native.token}"}, 200)
  raise "Missing account link" unless link.reload.verified_at
  request.call("login", {}, 200)
  result = JSON.parse(session.response.body).fetch("token")
  decoded = Utils::AuthToken.decode(token: result)
  raise "Wrong Lago user" unless decoded["sub"] == user.id
  raise "Inactive session" if Utils::AuthToken.sso_session_without_claims?(decoded)
  raise "Wrong organization" unless org.accessible_by_session?(**Utils::AuthToken.session_claims(decoded))
  raise "Cross-organization session" if Organization.new(id: SecureRandom.uuid).accessible_by_session?(**Utils::AuthToken.session_claims(decoded))
  session.post "/graphql", params: {query: "{ currentUser { id } invoices(limit: 1) { collection { id } } }"},
    headers: {"Authorization" => "Bearer #{result}", "X-Lago-Organization" => org.id}, as: :json
  data = JSON.parse(session.response.body)
  raise "Native invoice query failed: #{data.fetch("errors", []).map { |e| e["message"] }}" unless
    session.response.status == 200 && !data["errors"] && data.dig("data", "currentUser", "id") == user.id &&
    data.dig("data", "invoices", "collection") == []
  second = Organizations::CreateService.call!(name: "Fixture second", document_numbering: "per_organization").organization
  gql = lambda do |token, organization, query, variables = {}|
    session.post "/graphql", params: {query:, variables:},
      headers: {"Authorization" => "Bearer #{token}", "X-Lago-Organization" => organization.id}, as: :json
    JSON.parse(session.response.body)
  end
  rename = "mutation Change($input: UpdateOrganizationInput!) { updateOrganization(input: $input) { id legalName } }"
  change_name = lambda do |token, target|
    gql.call(token, target, rename, {input: {legalName: "Verified #{target.slug}"}})
  end
  raise "Organization admin crossed tenant boundary" unless change_name.call(result, second)["errors"].present? &&
    second.reload.legal_name.nil?

  Rails.application.load_tasks
  ENV["UNIHUB_SUBJECT"] = "fixture-instance-owner"
  administer = lambda do |action|
    task = Rake::Task["unihub:instance_admin:#{action}"]
    task.reenable
    task.invoke
  end
  administer.call("grant")
  actor = User.find_by!(unihub_instance_subject: ENV.fetch("UNIHUB_SUBJECT"))
  first_grant = actor.unihub_instance_grant_id
  administer.call("grant")
  raise "Repeated grant changed identity" unless first_grant && actor.reload.unihub_instance_grant_id == first_grant

  owner_claims = claims.merge(sub: ENV.fetch("UNIHUB_SUBJECT"))
  owner_access = jwt.call(owner_claims)
  owner_headers = {"X-UniHub-Operator-Subject" => Base64.urlsafe_encode64(owner_claims[:sub], padding: false)}
  request.call("login", {}, 403, owner_access)
  request.call("login", owner_headers, 200, owner_access)
  owner_token = JSON.parse(session.response.body).fetch("token")
  third = Organizations::CreateService.call!(name: "Fixture future", document_numbering: "per_organization").organization
  [org, second, third].each do |target|
    changed = change_name.call(owner_token, target)
    raise "Owner could not update #{target.slug}: #{changed["errors"]}" unless
      changed.dig("data", "updateOrganization", "id") == target.id && target.reload.legal_name == "Verified #{target.slug}"
  end
  visible = gql.call(owner_token, org, "{ currentUser { id organizations { id accessibleByCurrentSession } } }")
  opened = visible.dig("data", "currentUser", "organizations").select { it["accessibleByCurrentSession"] }
  raise "Wrong organization picker or actor" unless [org, second, third].all? { |o| opened.pluck("id").include?(o.id) } &&
    visible.dig("data", "currentUser", "id") == actor.id && !actor.cs_admin?
  raise "Role materialized into tenant RBAC" if MembershipRole.where(membership_id: actor.memberships.select(:id)).exists?

  native_actor = Utils::AuthToken.encode(user: actor, login_method: Organizations::AuthenticationMethods::EMAIL_PASSWORD)
  raise "Native login accepted for an instance actor" unless change_name.call(native_actor, third)["errors"].present?
  renewed = Utils::AuthToken.renew(token: owner_token)
  administer.call("revoke")
  [owner_token, renewed].each do |previous|
    raise "Revoked session accepted" unless change_name.call(previous, third)["errors"].present?
  end
  request.call("login", owner_headers, 403, owner_access)
  administer.call("grant")
  raise "Regrant resurrected old session" unless change_name.call(owner_token, third)["errors"].present?
  puts "PASS instance grant, two existing organizations, future organization, native picker, tenant isolation, revoke and regrant"

  link.destroy!
  raise "Unlinked session remained active" unless Utils::AuthToken.sso_session_without_claims?(decoded)
  request.call("login", {}, 403)
  puts "PASS existing account, dual proof, operator gate, audience, native session, organization and unlink"
  raise ActiveRecord::Rollback
end
