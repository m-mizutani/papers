# Input: {"workspace": {"id"}, "user": {"id", "email", "domain", "anonymous"}}
# Anonymous users (--anonymous) have the domain "anonymous.invalid"; to let
# them in, add: allow if input.user.anonymous
#
# The rule must define a boolean `allow` in package papers.authz: who may use
# the workspace. It may also forbid some writes to those it allows, with
# booleans that are false when not defined:
#   deny.write.body     the body: everything but comments, and HTML too
#   deny.write.comment  comments
#   deny.write.html     HTML: HTML papers, html and svg blocks
# for example: deny.write.html if input.user.anonymous
# Any other value under deny, or one that is not a boolean, is an error that
# keeps everyone out until it is fixed.
package papers.authz

default allow := false

allow if input.user.domain == "example.com"

allow if input.user.email in {"contractor@partner.example"}

# the --no-authn development user (remove in production)
allow if input.user.email == "dev@localhost"
