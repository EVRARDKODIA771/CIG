# CIG Backend

API Node.js 24 pour le site de la Communauté ivoirienne. Le futur frontend
utilisera Supabase Auth pour la connexion par e-mail et mot de passe,
la récupération du mot de passe et la déconnexion. Il transmettra le jeton
utilisateur à cette API dans l’en-tête `Authorization: Bearer <access_token>`.
Les actions d’administration passent par l’API.

## Démarrage sous Windows

Extraire l’archive dans `C:\` pour obtenir `C:\CIG\backend` et
`C:\CIG\frontend`. Dans PowerShell, avec Node.js 24 installé :

```powershell
Set-Location C:\CIG\backend
Copy-Item .env.example .env
npm.cmd test
npm.cmd start
```

Dans un autre terminal :

```powershell
Invoke-RestMethod http://localhost:3000/api/health
```

Cette vérification confirme que l’API répond. Les tests automatisés utilisent
un Supabase simulé. Aucune dépendance npm à installer.

## Connexion à Supabase

1. Créer le projet Supabase et relever son URL et ses clés API.
2. Renseigner `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY` et
   `SUPABASE_SECRET_KEY` dans `.env`. La clé secrète reste dans le backend.
3. Dans Authentication > Users, créer un compte administrateur et un compte
   membre de test. Copier l’UUID du compte administrateur dans `CIG_ADMIN_IDS`.
   Cette liste est réservée aux administrateurs autorisés à attribuer ou retirer les droits admin.
   Les autres administrateurs sont gérés dans Supabase Auth par l’API, sans redéploiement.
4. Désactiver l’inscription publique dans Supabase si les comptes sont réservés
   aux personnes ajoutées par l’équipe. Les premiers comptes sont créés dans le tableau de bord.
5. Redémarrer l’API. Pour valider la connexion avant de créer le frontend,
   ouvrir PowerShell et utiliser le script ci-dessous avec un compte de test.

```powershell
$supabaseUrl = Read-Host "URL Supabase"
$publishableKey = Read-Host "Clé publique Supabase"
$account = Get-Credential -Message "Compte Supabase de test (email et mot de passe)"
$login = Invoke-RestMethod -Method Post `
  -Uri "$supabaseUrl/auth/v1/token?grant_type=password" `
  -Headers @{ apikey = $publishableKey } -ContentType "application/json" `
  -Body (@{ email = $account.UserName; password = $account.GetNetworkCredential().Password } | ConvertTo-Json)
$sessionHeaders = @{ Authorization = "Bearer $($login.access_token)" }
Invoke-RestMethod http://localhost:3000/api/me -Headers $sessionHeaders
Invoke-RestMethod http://localhost:3000/api/admin/users -Headers $sessionHeaders
```

La dernière commande doit répondre 403 avec le compte membre. Configurer le
SMTP de production et les URL de redirection Supabase avant d’activer les
e-mails de récupération ou d’invitation du frontend.

## Routes

| Méthode et route | Accès | Résultat |
| --- | --- | --- |
| `GET /api/health` | Public | État de l’API |
| `GET /api/me` | Compte actif | Identité et rôle |
| `GET /api/admin/users?page=1` | Administrateur | Comptes et statut, 50 par page. Une page pleine indique qu’une page suivante peut exister. |
| `PATCH /api/admin/users?id=UUID` | Administrateur | Bloquer avec `{"blocked":true}` ou réactiver avec `{"blocked":false}` |

La liste affiche la dernière connexion connue, sans présumer que la personne
est actuellement en ligne. Un administrateur initial (indiqué par `canManageRoles: true`) peut envoyer
`{"role":"admin"}` ou `{"role":"member"}` à la même route PATCH pour
attribuer ou retirer les droits. Le rôle est enregistré dans
`app_metadata.cig_role` par le serveur et prend effet dès la prochaine requête.
Les administrateurs initiaux sont protégés contre le blocage et la modification
de leur rôle par l’API. Les administrateurs délégués gèrent les comptes membres. Chaque requête protégée vérifie le statut actuel du compte.

## GitHub et Vercel

Créer un dépôt privé pour `backend` et le pousser indépendamment du frontend.
Dans Vercel, importer ce dépôt avec la configuration **Other**, utiliser
Node.js 24 et renseigner les mêmes variables applicatives. Renseigner
`CIG_ALLOWED_ORIGINS` avec les origines exactes du frontend, séparées par des
virgules. Exemple en développement : `http://localhost:5173`. En production,
renseigner l’origine HTTPS du frontend. Ne pas publier le fichier `.env`.

Vérifier `/api/health` sur Vercel, puis répéter les appels ci-dessus avec
l’URL de déploiement. Utiliser un compte membre dédié pour vérifier le blocage
et la réactivation. Le futur frontend aura uniquement besoin de l’URL de l’API,
de l’URL Supabase et de la clé Supabase publique.
