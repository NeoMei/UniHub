# Run with bin/rails runner inside the disposable Lago test environment.
raise "Use an isolated fixture database" unless ENV["UNIHUB_FEDERATION_FIXTURE"] == "1" &&
  URI(ENV.fetch("DATABASE_URL")).host == "db" && ENV["UNIHUB_LAGO_PROXY_KEY_FILE"] == "/fixture-key"

issuer = Auth::UnihubAccessToken::ISSUER
subject = "fixture-operator"
membership = nil
password = SecureRandom.base64(36)
ActiveRecord::Base.transaction do
  org = Organization.create!(name: "Fixture billing", slug: "fixture-billing")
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
  link.destroy!
  raise "Unlinked session remained active" unless Utils::AuthToken.sso_session_without_claims?(decoded)
  request.call("login", {}, 403)
  puts "PASS existing account, dual proof, operator gate, audience, native session, organization and unlink"
  raise ActiveRecord::Rollback
end
