import { createHash, randomBytes } from 'node:crypto';
import { hashPassword, verifyPassword } from '../utils/password.js';
import { atomic, fail, invalid, one, rows } from './database.js';

const cookie = 'carga_sesion';
const lifetime = 8 * 60 * 60 * 1000;
const digest = (token) => createHash('sha256').update(token).digest('hex');
const cookieOptions = { httpOnly: true, sameSite: 'strict', secure: process.env.NODE_ENV === 'production', path: '/' };
const attemptLimit = 8;
const absentHash = await hashPassword(randomBytes(32).toString('hex'));

const getToken = (req) => req.headers.cookie?.split(';').map((part) => part.trim()).find((part) => part.startsWith(cookie + '='))?.slice(cookie.length + 1);
const checkAttempts = async (key) => {
  await rows('DELETE FROM public.intento_acceso WHERE vence <= now()', []);
  const entry = await one(`INSERT INTO public.intento_acceso (clave, intentos, vence)
    VALUES ($1, 1, now() + interval '15 minutes')
    ON CONFLICT (clave) DO UPDATE SET
      intentos = CASE WHEN intento_acceso.vence <= now() THEN 1 ELSE intento_acceso.intentos + 1 END,
      vence = CASE WHEN intento_acceso.vence <= now() THEN now() + interval '15 minutes' ELSE intento_acceso.vence END
    RETURNING intentos`, [digest(key)]);
  if (entry.intentos > attemptLimit) {
    fail(429, 'LOGIN_LIMIT', 'Demasiados intentos. Vuelve a intentar en unos minutos.');
  }
};

const validUsername = (username) => {
  const value = typeof username === 'string' ? username.trim() : '';
  if (!/^[\p{L}\d_.-]{3,60}$/u.test(value)) invalid('El usuario debe tener de 3 a 60 caracteres válidos.');
  return value;
};
const validFullName = (name) => {
  const value = typeof name === 'string' ? name.trim() : '';
  if (!value || [...value].length > 180) invalid('El nombre completo es obligatorio y admite hasta 180 caracteres.');
  return value;
};
const validatePassword = (password) => {
  if (typeof password !== 'string' || password.length < 12 || password.length > 256) {
    invalid('La contraseña debe tener entre 12 y 256 caracteres.');
  }
};

export const initializeOperator = async (username, password, fullName = username) => {
  const user = validUsername(username);
  const name = validFullName(fullName);
  validatePassword(password);
  const hash = await hashPassword(password);
  return atomic(async (transaction) => {
    const operator = await one(`INSERT INTO public.usuario(id,nombre_completo,nombre_usuario,password_hash)
      VALUES(1,$1,$2,$3) ON CONFLICT(id) DO NOTHING RETURNING id`, [name, user, hash], transaction);
    if (!operator) fail(409, 'OPERATOR_EXISTS', 'Ya existe una cuenta de operador.');
    return operator;
  });
};

export const login = async (req, res) => {
  const { usuario, password } = req.body || {};
  if (typeof usuario !== 'string' || !usuario.trim() || [...usuario.trim()].length > 60 ||
      typeof password !== 'string' || !password || password.length > 256) invalid('Escribe el usuario y la contraseña.');
  await checkAttempts(req.ip || 'desconocida');
  const account = await one('SELECT id,nombre_usuario,password_hash,activo FROM public.usuario WHERE nombre_usuario=$1', [usuario.trim()]);
  const match = await verifyPassword(password, account?.password_hash ?? absentHash);
  if (!match || !account?.activo) fail(401, 'INVALID_LOGIN', 'Usuario o contraseña incorrectos, o cuenta inactiva.');
  const token = randomBytes(32).toString('hex');
  const profile = await atomic(async (transaction) => {
    // Una contraseña verificada antes de un cambio no debe abrir otra sesión.
    const current = await one(`SELECT nombre_usuario usuario,nombre_completo FROM public.usuario
      WHERE id=$1 AND nombre_usuario=$2 AND password_hash=$3 AND activo`,
    [account.id, account.nombre_usuario, account.password_hash], transaction);
    if (!current) fail(401, 'INVALID_LOGIN', 'Usuario o contraseña incorrectos, o cuenta inactiva.');
    await rows('DELETE FROM public.usuario_sesion WHERE vence<=now()', [], transaction);
    await rows('INSERT INTO public.usuario_sesion(token_hash,usuario_id,vence) VALUES($1,$2,$3)',
      [digest(token), account.id, new Date(Date.now() + lifetime)], transaction);
    return current;
  });
  await rows('DELETE FROM public.intento_acceso WHERE clave=$1', [digest(req.ip || 'desconocida')]);
  res.cookie(cookie, token, { ...cookieOptions, maxAge: lifetime });
  return profile;
};

const sessionAccount = async (req, transaction) => {
  const token = getToken(req);
  if (!/^[a-f0-9]{64}$/.test(token || '')) fail(401, 'LOGIN_REQUIRED', 'Inicia sesión para continuar.');
  const account = await one(`SELECT u.id,u.nombre_usuario usuario,u.nombre_completo FROM public.usuario_sesion s
    JOIN public.usuario u ON u.id=s.usuario_id WHERE s.token_hash=$1 AND s.vence>now() AND u.activo`, [digest(token)], transaction);
  if (!account) fail(401, 'LOGIN_REQUIRED', 'La sesión terminó. Inicia sesión para continuar.');
  return account;
};

export const session = async (req) => {
  const { usuario, nombre_completo } = await sessionAccount(req);
  return { usuario, nombre_completo };
};

export const updateProfile = (req) => atomic(async (transaction) => {
  const { id } = await sessionAccount(req, transaction);
  const username = validUsername(req.body?.usuario);
  const name = validFullName(req.body?.nombre_completo);
  try {
    return await one(`UPDATE public.usuario SET nombre_usuario=$2,nombre_completo=$3 WHERE id=$1
      RETURNING nombre_usuario usuario,nombre_completo`, [id, username, name], transaction);
  } catch (error) {
    if (error.original?.constraint === 'usuario_nombre_usuario_key') {
      fail(409, 'USERNAME_TAKEN', 'Ese nombre de usuario ya está en uso.');
    }
    throw error;
  }
});

export const changePassword = async (req, res) => {
  const { id } = await sessionAccount(req);
  const { actual, nueva, confirmacion } = req.body || {};
  if (typeof actual !== 'string' || !actual || actual.length > 256) invalid('Escribe la contraseña actual.');
  validatePassword(nueva);
  if (nueva !== confirmacion) invalid('La nueva contraseña y su confirmación deben coincidir.');

  const key = 'password:' + id;
  await checkAttempts(key);
  const account = await one('SELECT password_hash FROM public.usuario WHERE id=$1', [id]);
  if (!account || !await verifyPassword(actual, account.password_hash)) {
    invalid('La contraseña actual es incorrecta.');
  }
  if (actual === nueva) invalid('La nueva contraseña debe ser distinta de la actual.');
  const hash = await hashPassword(nueva);
  await atomic(async (transaction) => {
    const current = await sessionAccount(req, transaction);
    if (current.id !== id) fail(401, 'LOGIN_REQUIRED', 'Inicia sesión para continuar.');
    const changed = await one(`UPDATE public.usuario SET password_hash=$2 WHERE id=$1 AND password_hash=$3
      RETURNING id`, [id, hash, account.password_hash], transaction);
    if (!changed) fail(409, 'PASSWORD_CHANGED', 'La contraseña cambió. Vuelve a iniciar sesión.');
    await rows('DELETE FROM public.usuario_sesion WHERE usuario_id=$1', [id], transaction);
  });
  await rows('DELETE FROM public.intento_acceso WHERE clave=$1', [digest(key)]);
  res.clearCookie(cookie, cookieOptions);
};

export const logout = async (req, res) => {
  const token = getToken(req);
  if (/^[a-f0-9]{64}$/.test(token || '')) await rows('DELETE FROM public.usuario_sesion WHERE token_hash=$1', [digest(token)]);
  res.clearCookie(cookie, cookieOptions);
};

