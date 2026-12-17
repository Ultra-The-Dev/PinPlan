# Revokes the Apple Development certificates that earlier TestFlight builds created through the App Store Connect API
# ("Created via API"). Each CI run's automatic signing makes a new one, and Apple stops making more once the team
# reaches its limit ("Your account has reached the maximum number of certificates"). The run that calls this makes a
# fresh one right after, so nothing is lost. Development certificates made on someone's own Mac (with their name) and
# every distribution certificate are left alone.
#
# Usage: ruby scripts/asc-revoke-dev-certs.rb   (env: ASC_KEY_ID, ASC_ISSUER_ID, ASC_KEY_PATH)
require "json"
require "net/http"
require "openssl"
require "base64"
require "uri"

def b64url(s)
  Base64.urlsafe_encode64(s, padding: false)
end

def token
  key = OpenSSL::PKey.read(File.read(ENV.fetch("ASC_KEY_PATH")))
  head = b64url(JSON.generate(alg: "ES256", kid: ENV.fetch("ASC_KEY_ID"), typ: "JWT"))
  now = Time.now.to_i
  body = b64url(JSON.generate(iss: ENV.fetch("ASC_ISSUER_ID"), iat: now, exp: now + 600, aud: "appstoreconnect-v1"))
  der = key.sign(OpenSSL::Digest.new("SHA256"), "#{head}.#{body}")
  # JWT wants the raw 64-byte r||s, not the DER sequence OpenSSL returns.
  r, s = OpenSSL::ASN1.decode(der).value.map { |v| v.value.to_s(2).rjust(32, "\0")[-32, 32] }
  "#{head}.#{body}.#{b64url(r + s)}"
end

AUTH = token

def api(method, path)
  uri = URI("https://api.appstoreconnect.apple.com#{path}")
  req = (method == :delete ? Net::HTTP::Delete : Net::HTTP::Get).new(uri)
  req["Authorization"] = "Bearer #{AUTH}"
  Net::HTTP.start(uri.host, uri.port, use_ssl: true) { |h| h.request(req) }
end

res = api(:get, "/v1/certificates?filter%5BcertificateType%5D=DEVELOPMENT,IOS_DEVELOPMENT&limit=200")
abort "Couldn't list certificates (HTTP #{res.code}): #{res.body[0, 300]}" unless res.is_a?(Net::HTTPSuccess)

certs = JSON.parse(res.body)["data"] || []
puts "#{certs.size} development certificate(s) on the team."
certs.each do |c|
  a = c["attributes"] || {}
  label = [a["name"], a["displayName"]].compact.join(" / ")
  unless label.include?("Created via API")
    puts "  keep    #{label} (expires #{a["expirationDate"]})"
    next
  end
  d = api(:delete, "/v1/certificates/#{c["id"]}")
  puts "  #{d.is_a?(Net::HTTPSuccess) ? "revoked" : "FAILED (HTTP #{d.code})"} #{label} (expires #{a["expirationDate"]})"
end
