# Everyone may read and comment; only the editors write the body, and nobody
# writes HTML (HTML papers, html and svg blocks).
package papers.authz

allow := true

# the --no-authn development user edits the handbook
deny.write.body if input.user.email != "dev@localhost"

deny.write.html := true
