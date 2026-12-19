import require from "requirejs";
import { partnerDbController } from "../../core/database/Controller/partnerDbController.js";
import * as Error from "../../core/errors/ErrorConstant.js";
import { PayloadCompiler } from "../../core/inc/access/PayloadCompiler.js";
import { authentications } from "../../core/utils/jwt.js";
import { NodeMailerfunction } from "../../core/utils/nodemailer.js";
import { OAuth2Client } from "google-auth-library";
import bcrypt from "bcrypt";
import dotenv from "dotenv";
import { mergeFcmTokenRegistration } from "../../core/utils/fcmTokenService.js";
import { error } from "ajv/dist/vocabularies/applicator/dependencies.js";
import { googleloginpartner } from "../controller/partnerauthcontroller.js";
import { messagingFunction } from "../../core/utils/msg91.js";
import { appleAuthentication1 } from "../../core/utils/appleUser.js";
dotenv.config();

const client = new OAuth2Client();


var CryptoJS = require("crypto-js");

export class partnerauthmiddleware { }

const MAX_OTP_ATTEMPTS = 3;

// Demo partner login for UAT and store review: the same DEMO_AUTH_ENABLED switch
// as the customer app, so it does nothing where demo login is off. The phones
// get a fixed OTP (DEMO_AUTH_OTP, default 1234) and no SMS is sent.
export function demoPartnerAuth(phone) {
  const enabled = String(process.env.DEMO_AUTH_ENABLED || "").toLowerCase() === "true";
  const phones = String(process.env.DEMO_PARTNER_PHONES || "9999999998")
    .split(",")
    .map((p) => normalizeIndianPhone(p))
    .filter(Boolean);
  return {
    isDemo: enabled && phones.includes(normalizeIndianPhone(phone)),
    otp: String(process.env.DEMO_AUTH_OTP || "1234").trim(),
  };
}

function normalizeIndianPhone(raw) {
  let digits = String(raw || "").replace(/\D/g, "");
  if (digits.length === 12 && digits.startsWith("91")) digits = digits.slice(2);
  if (digits.length === 11 && digits.startsWith("0")) digits = digits.slice(1);
  return digits;
}

export function resolveOnboardingStage(store) {
  if (!store) return "welcome";
  if (
    store.status === "terminated" ||
    store.status === "inactive" ||
    store.completion_status === "terminated"
  ) {
    return "blocked";
  }
  if (store.completion_status === "suspended") return "suspended";
  if (store.completion_status === "completed") return "approved";
  if (store.completion_status === "rejected") return "rejected";
  if (store.submitted_at) return "under_review";
  if (!store.store_type || !store.ownership_type) return "salon_type";
  return "profile";
}

export function buildPartnerCode(store) {
  if (!store?.id) return null;
  return store.partner_code || `GLP-${100000 + Number(store.id)}`;
}

partnerauthmiddleware.auth = {

  otp_login: async ({ body }) => {
    const normalizedPhone = normalizeIndianPhone(body?.phone);
    if (!/^\d{10}$/.test(normalizedPhone)) {
      throw Error.BadRequest("Please enter a valid 10-digit mobile number");
    }
    body.phone = normalizedPhone;
    console.log("🔍 [DEBUG] Starting otp_login process for phone:", normalizedPhone);
    const userFound = await partnerDbController.auth.checkPhoneExists(body);

    if (demoPartnerAuth(normalizedPhone).isDemo && userFound) {
      // Demo partner: no SMS, but the OTP window opens as usual.
      userFound.expiry = Number(Date.now()) + 300000;
      await partnerDbController.auth.createOTPExpiry(userFound);
      return "Otp Sent Successfully";
    }
    
    if (userFound != null && userFound != undefined && Object.keys(userFound).length != 0) {
      console.log("🔍 [DEBUG] Existing user found. Status:", userFound.status);
      if (userFound.status === "terminated" || userFound.status === "inactive") {
        console.warn("⚠️ [DEBUG] Account Terminated/Inactive for user:", userFound.id);
        throw Error.SomethingWentWrong("Account Terminated");
      } else {
        body.customerId = userFound.id;
        if (body.whatsapp_alerts !== undefined) {
          await partnerDbController.auth.updateWhatsAppPreference(
            userFound.id,
            normalizedPhone,
            body.whatsapp_alerts !== false,
          );
        }
        try {
          const msgSent = await messagingFunction.sendOTP(userFound);
          console.log("🚀 [OTP] Send result for existing user:", msgSent.data);
          
          var currentDate = Date.now();
          userFound.expiry = Number(currentDate) + Number(300000); // 5 mins
          await partnerDbController.auth.createOTPExpiry(userFound);
          
          return "Otp Sent Successfully";
        } catch (error) {
          console.error("❌ [OTP] Error sending OTP:", error.message);
          throw Error.SomethingWentWrong("Please Try Again Later!");
        }
      }
    } else {
      console.log("🔍 [DEBUG] User NOT found. Creating new partner record...");
      const code_1 = "OTP" + Math.floor(1000 + Math.random() * 9000);
      const newUser = await partnerDbController.auth.createPartner(body, code_1);
      
      if (newUser != null && newUser != undefined && Object.keys(newUser).length != 0) {
        try {
          var currentDate = Date.now();
          newUser.expiry = Number(currentDate) + Number(300000);
          await partnerDbController.auth.createOTPExpiry(newUser);

          const msgSent = await messagingFunction.sendOTP(newUser);
          console.log("🚀 [OTP] Send result for new user:", msgSent.data);

          return "Otp Sent Successfully";
        } catch (error) {
          console.error("❌ [OTP] Error sending OTP to new user:", error.message);
          throw Error.SomethingWentWrong("Please Try Again Later!");
        }
      } else {
        throw Error.SomethingWentWrong("Please Try Again Later!");
      }
    }
  },

  retry_otp: async ({ body }) => {
    const normalizedPhone = normalizeIndianPhone(body?.phone);
    if (!/^\d{10}$/.test(normalizedPhone)) {
      throw Error.BadRequest("Please enter a valid 10-digit mobile number");
    }
    const userFound = await partnerDbController.auth.checkPhoneExists({
      phone: normalizedPhone,
    });
    if (!userFound) {
      throw Error.BadRequest("Please request an OTP first");
    }
    if (userFound.status === "terminated" || userFound.status === "inactive") {
      throw Error.SomethingWentWrong("Account Terminated");
    }
    const retrytype = body?.retrytype === "text" ? "text" : "voice";
    await messagingFunction.retryOTP({ phone: normalizedPhone, retrytype });
    await partnerDbController.auth.createOTPExpiry({
      id: userFound.id,
      expiry: Date.now() + 300000,
    });
    return {
      message:
        retrytype === "voice"
          ? "Voice OTP call requested"
          : "OTP resent successfully",
      retrytype,
    };
  },

  otp_verify: async ({ body }, device) => {
    const normalizedPhone = normalizeIndianPhone(body?.phone);
    if (!/^\d{10}$/.test(normalizedPhone)) {
      throw Error.BadRequest("Please enter a valid 10-digit mobile number");
    }
    body.phone = normalizedPhone;
    console.log("🔍 [DEBUG] Starting otp_verify for phone:", normalizedPhone);
    const passwordSecret = process.env.passwordSecret;
    const userFound = await partnerDbController.auth.checkPhoneExists(body);

    if (userFound != null && userFound != undefined && Object.keys(userFound).length != 0) {
      if (Number(userFound.otp_attempts || 0) >= MAX_OTP_ATTEMPTS) {
        throw Error.BadRequest("Too many wrong OTP attempts. Request a new OTP.");
      }

      var currentTime = Number(Date.now());
      var expiryMinutes = Number(300000); // 5 mins
      var expiryTime = userFound.otpExpiration
        ? new Date(userFound.otpExpiration).getTime()
        : 0;
      var initiatedTime = expiryTime - expiryMinutes;
      var expired = currentTime - initiatedTime;

      if (expiryTime > 0 && expired <= expiryMinutes) {
        // Real OTP verify via MSG91
        const demo = demoPartnerAuth(normalizedPhone);
        let verifyMsg = demo.isDemo
          ? { data: { type: String(body?.otp ?? "").trim() === demo.otp ? "success" : "error" } }
          : await messagingFunction.verifyOTP(body);
        console.log("🔍 [OTP] Verify result:", verifyMsg.data);

        if (verifyMsg.data.type == "success") {
          await partnerDbController.auth.updateOTPExpiry(userFound);
          
          const token = await authentications.generatePartnerJWt({ id: userFound.id, status: "active" });

          if (token) {
            var encryptedToken = CryptoJS.AES.encrypt(token, passwordSecret).toString();
            const isRegister = !!(
              userFound.name ||
              userFound.store_type ||
              userFound.address_id ||
              userFound.docs
            );

            const addSession = await partnerDbController.auth.createSession(encryptedToken, device, userFound.id);

            if (addSession) {
              const onboarding = await partnerDbController.app.getOnboardingStateV2(userFound.id);
              const partnerCode =
                onboarding.partner_code ||
                (userFound.completion_status === "completed" ? buildPartnerCode(userFound) : null);
              if (userFound.completion_status === "completed" && !userFound.partner_code && partnerCode) {
                await partnerDbController.Models.Store.update(
                  { partner_code: partnerCode },
                  { where: { id: userFound.id } },
                );
              }
              return {
                token: encryptedToken,
                store_id: userFound.id,
                name: onboarding.name || userFound.name,
                phone: userFound.phone,
                isRegister,
                completion_status: onboarding.completion_status || "pending",
                status: onboarding.status || "active",
                submitted_at: onboarding.submitted_at || null,
                approved_at: onboarding.approved_at || null,
                partner_code: partnerCode,
                onboarding_stage: onboarding.onboarding_stage,
                missing_sections: onboarding.missing_sections,
                first_missing_step: onboarding.first_missing_step,
                is_profile_complete: onboarding.is_profile_complete,
                rejection_reason: onboarding.rejection_reason || null,
              };
            } else {
              throw Error.SomethingWentWrong("Session creation failed");
            }

          } else {
            throw Error.SomethingWentWrong();
          }
        } else if (verifyMsg.data.type == "error") {
          const attempts = await partnerDbController.auth.incrementOtpAttempts(userFound.id);
          const remaining = Math.max(0, MAX_OTP_ATTEMPTS - attempts);
          const msg =
            remaining > 0
              ? `Wrong OTP · ${remaining} ${remaining === 1 ? "try" : "tries"} left`
              : "Too many wrong OTP attempts. Request a new OTP.";
          throw Error.BadRequest(msg);
        }
      } else {
        throw Error.BadRequest("OTP expired. Please request a new one.");
      }
    } else {
      throw Error.BadRequest("User Not Found");
    }
  },

  getSession: async ({ user }) => {
    if (!user?.id) {
      throw Error.AuthenticationFailed();
    }
    const onboarding = await partnerDbController.app.getOnboardingStateV2(user.id);
    const partnerCode =
      onboarding.partner_code ||
      (user.completion_status === "completed" ? buildPartnerCode(user) : null);
    return {
      store_id: user.id,
      name: onboarding.name || user.name || null,
      phone: user.phone || null,
      completion_status: onboarding.completion_status || "pending",
      status: onboarding.status || "active",
      submitted_at: onboarding.submitted_at || null,
      approved_at: onboarding.approved_at || null,
      partner_code: partnerCode,
      onboarding_stage: onboarding.onboarding_stage,
      missing_sections: onboarding.missing_sections,
      first_missing_step: onboarding.first_missing_step,
      is_profile_complete: onboarding.is_profile_complete,
      rejection_reason: onboarding.rejection_reason || null,
    };
  },


  emaillogin: async ({ email, password }, deviceinfo) => {
    console.log("🚀 ~ password:", password)
    console.log("🚀 ~ email:", email)
    try {
      let registered = false;
      const user = await partnerDbController.auth.checkuser(email)
      console.log("🚀 ~ user:", user)
      const passwordSecret = process.env.passwordSecret;
      console.log("🚀 ~ passwordSecret:", passwordSecret)

      if (user != null || user != undefined) {

        if (String(user.status).toLowerCase() === "active") {

          const dbpassword = user.password;
          const getaddress = await partnerDbController.auth.getaddress(user.id);


          if (getaddress != null && getaddress != undefined) {
            registered = true;
          }
          const match = await bcrypt.compare(password, dbpassword);
          console.log("🚀 ~ match:", match)
          if (!match) {
            return ("password incorrect");
          }
          const findSession = await partnerDbController.auth.checksession(user.id)
          if (findSession == null || findSession == undefined || findSession.status === "inactive") {
            const token = await authentications.generatePartnerJWt({ username: user.username, id: user.id, role: user.role, status: "active" });
            if (token != null || token != undefined) {
              var encryptedToken = CryptoJS.AES.encrypt(token, passwordSecret).toString();
              const addSession = await partnerDbController.auth.insertsession(encryptedToken, user.id, deviceinfo)
              if (addSession != null && addSession != undefined && Object.keys(addSession).length != 0) {
                return { token: encryptedToken, role: user.role_id, name: user.name, registered: registered };
              } else {
                throw Error.SomethingWentWrong("Failed to Create Session");
              }
            }
          } else if (findSession.status === "active") {
            const destroysession = await partnerDbController.auth.destroysession(findSession.id)
            if (destroysession) {
              const token = await authentications.generatePartnerJWt({ username: user.username, id: user.id, role: user.role, status: "active" });
              if (token != null || token != undefined) {
                var encryptedToken = CryptoJS.AES.encrypt(token, passwordSecret).toString();
                const addSession = await partnerDbController.auth.insertsession(encryptedToken, user.id, deviceinfo);
                return { token: encryptedToken, role: user.role_id, name: user.name, registered: registered };
              }
            }
          }
        } else {
          throw Error.AuthenticationFailed("Account InActive");
        }
      } else {
        // password = "madd1234"; //default password for new user
        const new_password = await bcrypt.hash(password, 10);
        const data = await partnerDbController.auth.adduser(email, new_password);
        if (data === undefined) {
          throw Error.SomethingWentWrong("cannot add user")
        }
        const res = await NodeMailerfunction.Email.getStarted(email, data.id);

        return "verification  mail has been sent to the email "

      }
    } catch (error) {
      console.log("🚀 ~ partnerauthmiddleware.auth.emaillogin= ~ error:", error);
      throw Error.SomethingWentWrong(error.message || "Authentication failed")
    }
  },

  verifyemail: async ({ verifyEmail }) => {
    try {
      const verfieddata = await authentications.verifyEmailToken(verifyEmail);


      const userId = verfieddata.userId;


      const data = await partnerDbController.auth.registerupdateuser(verfieddata.userId);

      return "user has been verified sucssesfully ."

    } catch (error) {
      throw Error.AuthenticationFailed();
    }
  },
  logout: async ({ headers }) => {
    try {
      const rawToken = String(headers.partnertoken || "")
        .replace(/^Bearer\s+/i, "")
        .trim();
      const result = await partnerDbController.auth.logout(rawToken);

      return "logout sucssesfull"
    } catch (error) {
      throw Error.AuthenticationFailed();
    }
  },
  getdeviceId: async ({ body, user }) => {
    try {
      const checkuser = await partnerDbController.auth.checkUserExists(body, user.id);
      if (!checkuser) {
        throw Error.SomethingWentWrong("User Not Found");
      }
      if (!body.device_id?.trim()) {
        throw Error.BadRequest("device_id is required");
      }
      const tokens = mergeFcmTokenRegistration(
        checkuser.deviceId,
        body.device_id.trim()
      );
      await partnerDbController.auth.addDeviceId(tokens, user.id);
      return "Fcm Token Updated Successfully";
    } catch (error) {
      if (error.status) throw error;
      throw Error.SomethingWentWrong("cannot get device id");
    }
  },
  deleteaccount: async ({ body, user }) => {
    try {
      const checkuser = await partnerDbController.auth.checkUserExists(body, user.id);
      if (!checkuser) {
        throw Error.SomethingWentWrong("User Not Found")
      }
      const deleteaccount = await partnerDbController.auth.deleteAccount(user.id);
      if (deleteaccount) {
        return "Account Deleted Successfully";
      } else {
        throw Error.SomethingWentWrong("cannot delete account")
      }
    } catch (error) {
      throw Error.SomethingWentWrong("cannot delete account")
    }
  },
  verifypartner: async ({ headers }) => {
    if (headers.hasOwnProperty("partnertoken")) {
      //check authentication
      const passwordSecret = process.env.passwordSecret;
      // Clients sometimes send `Bearer <token>`; session rows store the raw encrypted token.
      const rawToken = String(headers.partnertoken || "")
        .replace(/^Bearer\s+/i, "")
        .trim();
      if (!rawToken) {
        throw Error.AuthenticationFailed();
      }
      const findSession = await partnerDbController.auth.findsession(rawToken);
      if (findSession != null && findSession != undefined && findSession.status == "active") {

        //decrypt token
        var plain = CryptoJS.AES.decrypt(findSession.token, passwordSecret);

        findSession.token = plain.toString(CryptoJS.enc.Utf8);
        //decode token
        const decoded = await authentications.verifyPartnerJWt(findSession.token);
        if (decoded != null && decoded != undefined && decoded.status == "active") {
          const foundUser = await partnerDbController.auth.checkUserIdExists(decoded);
          if (foundUser != null && foundUser != undefined && Object.keys(foundUser).length != 0) {
            return foundUser;
          } else {
            throw Error.AuthenticationFailed();
          }
        } else {
          //inactive token if expired null || undefined
          const destroySessionResult = await partnerDbController.auth.destroysession(findSession.id);
          if (destroySessionResult) {
            throw Error.AuthenticationFailed("Session Timed Out");
          }
          throw Error.AuthenticationFailed("Session Timed Out");
        }
      } else {
        throw Error.AuthenticationFailed();
      }
    } else {
      throw Error.AuthenticationFailed();

    }
  },

  googleloginpartner: async ({ token }, deviceinfo) => {
    try {
      let registered = false;
      const parts = token.split('.');
      if (parts.length !== 3) {
        return res.status(400).send({ error: 'Invalid token format' });
      }
      const payload_1 = JSON.parse(Buffer.from(parts[1], 'base64').toString('utf-8'));
      console.log("🚀 ~ payload_1:", payload_1)
      const passwordSecret = process.env.passwordSecret;
      let ticket
      try {
        ticket = await client.verifyIdToken({
          idToken: token,
          audience: process.env.GOOGLE_CLIENT_ID_3
        });
      } catch (error) {
        ticket = await client.verifyIdToken({
          idToken: token,
          audience: process.env.GOOGLE_CLIENT_ID_2
        });
      }
      const payload = ticket.getPayload();
      const user = await partnerDbController.auth.checkuser(payload.email);
      console.log("🚀 ~ user:", user)
      const getaddress = await partnerDbController.auth.getaddress(user?.id);
      if (getaddress != null && getaddress != undefined) {
        registered = true;
      }
      let userId, username, role, name, roleId;
      if (user !== null && user !== undefined) {
        userId = user.id;
        username = user.username;
        role = user.role;
        name = user.name;
        roleId = user.role_id;
        const findSession = await partnerDbController.auth.checksession(userId);
        console.log("🚀 ~ findSession:", findSession)
        if (findSession && findSession.status === "active") {
          await partnerDbController.auth.destroysession(findSession.token);
        }
      } else {
        const newUser = await partnerDbController.auth.adduser_1(
          payload.email
        );
        console.log("🚀 ~ newUser:", newUser)
        if (!newUser) {
          throw Error.SomethingWentWrong("Failed to create user");
        }
        userId = newUser.id;
        username = newUser.firstname;

      }
      const Token = await authentications.generatePartnerJWt({
        username: username,
        id: userId,
        status: "active",
        registered: registered
      });
      if (!Token) {
        throw Error.SomethingWentWrong("Failed to generate token");
      }
      const encryptedToken = CryptoJS.AES.encrypt(Token, passwordSecret).toString();
      const addSession = await partnerDbController.auth.insertsession(encryptedToken, userId, deviceinfo);
      if (!addSession || Object.keys(addSession).length === 0) {
        throw Error.SomethingWentWrong("Failed to Create Session");
      }
      return {
        token: encryptedToken,
        role: roleId,
        name: name,
        registered: registered
      };
    } catch (error) {
      console.log("🚀 ~ authusermiddleware.goooglelogin= ~ error:", error)
      throw Error.SomethingWentWrong(error.message || "Authentication failed");
    }
  },


  // appleLoginPartner: async ({ body }, deviceinfo) => {
  //   try {
  //     console.log("🚀 ~ body:", body);
  //     const appleUser = await appleAuthentication.appleLogin(body.authCode);
  //     console.log("🚀 ~ appleUser:", appleUser);
  //     if (!appleUser || Object.keys(appleUser).length === 0) {
  //       throw Error.SomethingWentWrong("Invalid Apple login data");
  //     }
  //     let registered = false;
  //     const user = await partnerDbController.auth.checkuser(appleUser.email);
  //     console.log("🚀 ~ user:", user);
  //     const getaddress = await partnerDbController.auth.getaddress(user?.id);
  //     if (getaddress != null && getaddress != undefined) {
  //       registered = true;
  //     }
  //     let userId, username, name, roleId = null;

  //     if (user) {
  //       userId = user.id;
  //       name = user.name || null;
  //       username = user.email;
  //       const oldSession = await partnerDbController.auth.checksession(userId);
  //       if (oldSession && oldSession.status === "active") {
  //         await partnerDbController.auth.destroysession(oldSession.token);
  //       }
  //     } else {
  //       const newUser = await partnerDbController.auth.adduser_1(
  //         appleUser.email,
  //         appleUser.name
  //       );
  //       if (!newUser) {
  //         throw Error.SomethingWentWrong("Failed to create user");
  //       }
  //       userId = newUser.id;
  //       username = newUser.email;
  //       name = newUser.name || null;
  //     }
  //     const passwordSecret = process.env.passwordSecret;
  //     const Token = await authentications.generatePartnerJWt({
  //       username,
  //       id: userId,
  //       status: "active",
  //       registered
  //     });
  //     console.log("🚀 ~ Token:", Token);
  //     if (!Token) {
  //       throw Error.SomethingWentWrong("Failed to generate token");
  //     }
  //     const encryptedToken = CryptoJS.AES.encrypt(Token, passwordSecret).toString();
  //     console.log("🚀 ~ encryptedToken:", encryptedToken);
  //     const addSession = await partnerDbController.auth.insertsession(
  //       encryptedToken,
  //       userId,
  //       deviceinfo
  //     );
  //     console.log("🚀 ~ addSession:", addSession);
  //     if (!addSession || Object.keys(addSession).length === 0) {
  //       throw Error.SomethingWentWrong("Failed to Create Session");
  //     }
  //     return {
  //       token: encryptedToken,
  //       name,
  //       registered
  //     };
  //   } catch (error) {
  //     console.log("🚀 ~ appleLoginPartner = ~ error:", error);
  //     throw Error.SomethingWentWrong(error.message || "Authentication failed");
  //   }
  // },

  appleLoginPartner: async ({ body }, deviceinfo) => {
    console.log("🚀 ~ body:", body);
    try {
      let registered = false;
      const appleUser = await appleAuthentication1.appleLogin(body);
      console.log("🚀 ~ appleUser:", appleUser);
      if (!appleUser || Object.keys(appleUser).length === 0) {
        throw Error.SomethingWentWrong("Invalid Apple login data");
      }
      const user = await partnerDbController.auth.checkuser(appleUser.email);
      console.log("🚀 ~ user:", user);
      const getaddress = await partnerDbController.auth.getaddress(user?.id);
      if (getaddress != null && getaddress != undefined) {
        registered = true;
      }
      let userId, username, name;

      if (user) {
        registered = true;
        if (!user.apple_sub && appleUser.sub) {
          await partnerDbController.Models.Store.update(
            { apple_sub: appleUser.sub },
            { where: { id: user.id } }
          );
        }
        userId = user.id;
        name = user.name || null;
        username = user.email;
        const oldSession = await partnerDbController.auth.checksession(userId);
        console.log("🚀 ~ oldSession:", oldSession)
        if (oldSession && oldSession.status === "active") {
          await partnerDbController.auth.destroysession(oldSession.token);
        }
      } else {
        registered = false;
        const newUser = await partnerDbController.auth.adduser_2(
          appleUser.email,
          appleUser.name,
          appleUser.sub
        );
        console.log("🚀 ~ newUser:", newUser);
        if (!newUser) {
          throw Error.SomethingWentWrong("Failed to create user");
        }
        userId = newUser.id;
        username = newUser.email;
        name = newUser.name || null;
      }
      const passwordSecret = process.env.passwordSecret;
      console.log("🚀 ~ passwordSecret:", passwordSecret)
      const token = await authentications.generatePartnerJWt({
        username,
        id: userId,
        status: "active",
        registered: registered
      });
      console.log("🚀 ~ token:", token)
      if (!token) {
        throw Error.SomethingWentWrong("Failed to generate token");
      }
      const encryptedToken = CryptoJS.AES.encrypt(token, passwordSecret).toString();
      console.log("🚀 ~ encryptedToken:", encryptedToken);
      const addSession = await partnerDbController.auth.insertsession(
        encryptedToken,
        userId,
        deviceinfo
      );
      console.log("🚀 ~ addSession:", addSession);
      if (!addSession || Object.keys(addSession).length === 0) {
        throw Error.SomethingWentWrong("Failed to create session");
      }
      return {
        token: encryptedToken,
        name: name,
        registered: registered
      };
    } catch (error) {
      console.log("🚀 ~ appleLoginPartner = ~ error:", error);
      throw Error.SomethingWentWrong(error.message || "Authentication failed");
    }
  }

}


